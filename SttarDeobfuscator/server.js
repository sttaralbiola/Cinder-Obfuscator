'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = Number(process.env.PORT || 10000);
const ENGINE_DIR = process.env.ENGINE_DIR || '/opt/luraph';
const ENGINE_ENTRY = path.join(ENGINE_DIR, 'deob.js');
const JOB_ROOT = path.join(os.tmpdir(), 'sttar-deobfuscator');
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_WAITING_JOBS = 3;
const JOB_TTL_MS = 30 * 60 * 1000;
const HARD_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_LOG_LINES = 260;

fs.mkdirSync(JOB_ROOT, { recursive: true });

app.disable('x-powered-by');
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'same-origin' }
}));
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: '1h'
}));

const jobs = new Map();
const queue = [];
let workerBusy = false;

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many uploads. Please wait a little before trying again.' }
});

const storage = multer.diskStorage({
  destination(req, file, callback) {
    callback(null, req.jobDir);
  },
  filename(req, file, callback) {
    callback(null, 'input' + path.extname(file.originalname).toLowerCase());
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 0,
    parts: 1
  },
  fileFilter(req, file, callback) {
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!['.lua', '.txt'].includes(extension)) {
      return callback(new Error('Unsupported file type. Upload a .lua or .txt file.'));
    }
    callback(null, true);
  }
});

function addLog(job, text, stream = 'engine') {
  const cleaned = String(text)
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, 900);

  if (!cleaned) return;
  const entry = {
    time: new Date().toISOString(),
    stream,
    text: cleaned
  };
  job.logs.push(entry);
  if (job.logs.length > MAX_LOG_LINES) {
    job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
  }
  job.updatedAt = Date.now();

  const line = cleaned.toLowerCase();
  if (line.includes('obfuscator:') || line.includes('detect')) {
    job.stage = 'Detecting obfuscator';
  } else if (line.includes('ast parse') || line.includes('parsing')) {
    job.stage = 'Parsing Luau source';
  } else if (line.includes('tracing')) {
    job.stage = 'Tracing virtual machine';
  } else if (
    line.includes('devirt') ||
    line.includes('constant') ||
    line.includes('lifting') ||
    line.includes('proto') ||
    line.includes('cfg') ||
    line.includes('ssa') ||
    line.includes('control flow')
  ) {
    job.stage = 'Reconstructing Luau code';
  } else if (line.includes('result:') || line.includes('wrote')) {
    job.stage = 'Writing deobfuscated file';
  } else if (line.includes('normaliz')) {
    job.stage = 'Preparing script';
  }
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    filename: job.originalName,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    logs: job.logs,
    error: job.error,
    outputSize: job.outputSize || null,
    downloadUrl: job.status === 'completed' ? '/api/jobs/' + job.id + '/download' : null
  };
}

function removeJobFiles(job) {
  if (!job || !job.dir) return;
  try {
    fs.rmSync(job.dir, { recursive: true, force: true });
  } catch (error) {
    console.error('[cleanup]', error.message);
  }
}

function scheduleCleanup(job) {
  const timer = setTimeout(() => {
    removeJobFiles(job);
    jobs.delete(job.id);
  }, JOB_TTL_MS);
  timer.unref();
}

function flushBuffer(job, state, streamName) {
  if (state.buffer) {
    addLog(job, state.buffer, streamName);
    state.buffer = '';
  }
}

function consumeOutput(job, state, chunk, streamName) {
  state.buffer += chunk.toString('utf8');
  const lines = state.buffer.split(/\r?\n/);
  state.buffer = lines.pop() || '';
  for (const line of lines) addLog(job, line, streamName);
}

function killProcessGroup(child, signal) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

async function executeJob(job) {
  job.status = 'running';
  job.stage = 'Starting Luraph engine';
  job.startedAt = new Date().toISOString();
  addLog(job, 'Starting the pinned Luraph deobfuscator engine.');
  addLog(job, 'Engine output below is streamed directly from the process.');

  const args = [
    ENGINE_ENTRY,
    job.inputPath,
    '-o', job.outputPath,
    '--timeout', '1200',
    '--budget', '1200',
    '--max-runs', '12'
  ];

  await new Promise((resolve) => {
    let child;
    let hardTimer = null;
    let finished = false;
    let timedOut = false;
    const stdoutState = { buffer: '' };
    const stderrState = { buffer: '' };

    function finish(code, signal, spawnError) {
      if (finished) return;
      finished = true;
      if (hardTimer) clearTimeout(hardTimer);
      flushBuffer(job, stdoutState, 'stdout');
      flushBuffer(job, stderrState, 'stderr');

      if (spawnError) {
        addLog(job, spawnError.message, 'error');
      }

      let outputExists = false;
      try {
        outputExists = fs.existsSync(job.outputPath) && fs.statSync(job.outputPath).isFile();
        if (outputExists) job.outputSize = fs.statSync(job.outputPath).size;
      } catch {}

      if (!timedOut && code === 0 && outputExists && job.outputSize > 0) {
        job.status = 'completed';
        job.stage = 'Deobfuscation complete';
        addLog(job, 'Deobfuscated file generated successfully.');
        addLog(job, 'Output size: ' + job.outputSize + ' bytes.');
        try { fs.unlinkSync(job.inputPath); } catch {}
      } else {
        job.status = 'failed';
        job.stage = timedOut ? 'Execution timed out' : 'Deobfuscation failed';
        const tail = job.logs.slice(-14).map((entry) => entry.text).join('\n');
        if (timedOut) {
          job.error = 'The engine exceeded the 20-minute server execution limit. Try a smaller script or a later run.\n\n' + tail;
        } else {
          const exitInfo = spawnError
            ? spawnError.message
            : 'Engine exited with code ' + String(code) + (signal ? ' (' + signal + ')' : '') + '.';
          job.error = exitInfo + (tail ? '\n\nEngine output:\n' + tail : '');
        }
        removeJobFiles({ dir: job.dir });
      }

      job.finishedAt = new Date().toISOString();
      job.updatedAt = Date.now();
      scheduleCleanup(job);
      resolve();
    }

    try {
      child = spawn(process.execPath, args, {
        cwd: ENGINE_DIR,
        env: {
          ...process.env,
          PYTHON_BIN: process.env.PYTHON_BIN || 'python3',
          WINEDEBUG: '-all'
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
      });
    } catch (error) {
      finish(null, null, error);
      return;
    }

    child.stdout.on('data', (chunk) => consumeOutput(job, stdoutState, chunk, 'stdout'));
    child.stderr.on('data', (chunk) => consumeOutput(job, stderrState, chunk, 'stderr'));
    child.on('error', (error) => finish(null, null, error));
    child.on('close', (code, signal) => finish(code, signal, null));

    hardTimer = setTimeout(() => {
      timedOut = true;
      addLog(job, 'Server safety limit reached (20 minutes); stopping this run.', 'error');
      killProcessGroup(child, 'SIGTERM');
      const forceTimer = setTimeout(() => {
        if (!finished) {
          killProcessGroup(child, 'SIGKILL');
          finish(null, 'SIGKILL', null);
        }
      }, 5000);
      forceTimer.unref();
    }, HARD_TIMEOUT_MS);
  });
}

function runQueue() {
  if (workerBusy) return;
  let nextId = null;
  while (queue.length && !nextId) {
    const candidate = queue.shift();
    const candidateJob = jobs.get(candidate);
    if (candidateJob && candidateJob.status === 'queued') nextId = candidate;
  }
  if (!nextId) return;

  const job = jobs.get(nextId);
  workerBusy = true;
  executeJob(job)
    .catch((error) => {
      job.status = 'failed';
      job.stage = 'Deobfuscation failed';
      job.error = error.message || 'Unexpected server error.';
      job.finishedAt = new Date().toISOString();
      addLog(job, job.error, 'error');
      removeJobFiles({ dir: job.dir });
      scheduleCleanup(job);
    })
    .finally(() => {
      workerBusy = false;
      runQueue();
    });
}

app.get('/healthz', (req, res) => {
  const ready = fs.existsSync(ENGINE_ENTRY)
    && fs.existsSync(path.join(ENGINE_DIR, 'bin', 'luau.exe'))
    && fs.existsSync(path.join(ENGINE_DIR, 'bin', 'luau-ast.exe'));
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'engine_missing',
    app: 'Sttar Deobfuscator'
  });
});

app.post('/api/deobfuscate', uploadLimiter, (req, res, next) => {
  req.jobId = crypto.randomUUID();
  req.jobDir = path.join(JOB_ROOT, req.jobId);
  try {
    fs.mkdirSync(req.jobDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    return next(error);
  }
  next();
}, upload.single('script'), (req, res) => {
  if (!req.file) {
    removeJobFiles({ dir: req.jobDir });
    return res.status(400).json({ error: 'Choose a .lua or .txt file first.' });
  }

  if (queue.length >= MAX_WAITING_JOBS) {
    removeJobFiles({ dir: req.jobDir });
    return res.status(503).json({ error: 'The deobfuscator queue is full. Please try again shortly.' });
  }

  const job = {
    id: req.jobId,
    dir: req.jobDir,
    inputPath: req.file.path,
    outputPath: path.join(req.jobDir, 'deobfuscated.lua'),
    originalName: path.basename(req.file.originalname).slice(0, 120),
    status: 'queued',
    stage: workerBusy ? 'Waiting for the engine' : 'Queued',
    createdAt: new Date().toISOString(),
    updatedAt: Date.now(),
    logs: [],
    error: null,
    outputSize: null
  };

  jobs.set(job.id, job);
  queue.push(job.id);
  addLog(job, 'Upload received (' + req.file.size + ' bytes).');
  addLog(job, 'Waiting for a worker slot.');
  res.status(202).json({ id: job.id, status: job.status });
  runQueue();
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found or expired. Upload the file again.' });
  res.json(publicJob(job));
});

app.get('/api/jobs/:id/download', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found or expired. Upload the file again.' });
  if (job.status !== 'completed' || !fs.existsSync(job.outputPath)) {
    return res.status(409).json({ error: 'The deobfuscated file is not ready.' });
  }
  res.download(job.outputPath, 'deobfuscated.lua');
});

app.use((error, req, res, next) => {
  if (req.jobDir) removeJobFiles({ dir: req.jobDir });

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File is larger than the 5 MB upload limit.' });
    }
    return res.status(400).json({ error: error.message });
  }

  if (error && error.message && error.message.startsWith('Unsupported file type')) {
    return res.status(415).json({ error: error.message });
  }

  console.error('[request]', error);
  res.status(500).json({ error: 'The upload could not be processed. Please try again.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('Sttar Deobfuscator listening on port ' + PORT);
  console.log('Engine directory: ' + ENGINE_DIR);
});
