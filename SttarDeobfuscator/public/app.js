'use strict';

const fileInput = document.getElementById('script-file');
const dropZone = document.getElementById('drop-zone');
const selectedFileCard = document.getElementById('selected-file');
const fileName = document.getElementById('file-name');
const fileSize = document.getElementById('file-size');
const runButton = document.getElementById('deobfuscate-button');
const buttonLabel = document.getElementById('button-label');
const statusPill = document.getElementById('status-pill');
const stageName = document.getElementById('stage-name');
const stageIndicator = document.getElementById('stage-indicator');
const activityTrack = document.getElementById('activity-track');
const consoleBox = document.getElementById('console');
const consoleLive = document.getElementById('console-live');
const resultCard = document.getElementById('result-card');
const resultSize = document.getElementById('result-size');
const downloadLink = document.getElementById('download-link');
const errorCard = document.getElementById('error-card');
const errorMessage = document.getElementById('error-message');

let selectedFile = null;
let isBusy = false;
let pollTimer = null;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown size';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString([], { hour12: false });
}

function setStatus(status, label) {
  statusPill.className = 'status-pill ' + status;
  statusPill.textContent = label;
  stageIndicator.className = 'stage-indicator';
  activityTrack.className = 'activity-track';
  consoleLive.className = 'console-live';

  if (status === 'running' || status === 'queued') {
    stageIndicator.classList.add('active');
    activityTrack.classList.add('active');
    consoleLive.classList.add('active');
    consoleLive.textContent = status === 'queued' ? '● QUEUED' : '● LIVE';
  } else if (status === 'completed') {
    stageIndicator.classList.add('done');
    activityTrack.classList.add('done');
    consoleLive.classList.add('done');
    consoleLive.textContent = '● COMPLETE';
  } else if (status === 'failed') {
    stageIndicator.classList.add('error');
    activityTrack.classList.add('error');
    consoleLive.classList.add('error');
    consoleLive.textContent = '● FAILED';
  } else {
    consoleLive.textContent = '● STANDBY';
  }
}

function renderLogs(logs) {
  consoleBox.replaceChildren();
  if (!Array.isArray(logs) || logs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'console-empty';
    empty.textContent = 'Waiting for engine output…';
    consoleBox.appendChild(empty);
    return;
  }

  for (const entry of logs) {
    const row = document.createElement('div');
    row.className = 'log-line ' + (entry.stream || 'engine');
    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatTime(entry.time);
    const message = document.createElement('span');
    message.className = 'log-message';
    message.textContent = entry.text || '';
    row.append(time, message);
    consoleBox.appendChild(row);
  }
  consoleBox.scrollTop = consoleBox.scrollHeight;
}

function clearResult() {
  resultCard.hidden = true;
  errorCard.hidden = true;
  errorMessage.textContent = '';
  downloadLink.removeAttribute('href');
}

function setSelectedFile(file) {
  if (!file) return;
  const extension = file.name.toLowerCase().split('.').pop();
  if (!['lua', 'txt'].includes(extension)) {
    showLocalError('Unsupported file type. Choose a .lua or .txt file.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showLocalError('This file is larger than the 5 MB upload limit.');
    return;
  }
  if (file.size === 0) {
    showLocalError('This file is empty.');
    return;
  }

  selectedFile = file;
  fileName.textContent = file.name;
  fileSize.textContent = formatBytes(file.size);
  selectedFileCard.hidden = false;
  clearResult();
  stageName.textContent = 'Ready to process';
  setStatus('idle', 'READY');
  runButton.disabled = isBusy;
}

function showLocalError(message) {
  clearResult();
  errorCard.hidden = false;
  errorMessage.textContent = message;
  stageName.textContent = 'Upload check failed';
  setStatus('failed', 'FAILED');
  runButton.disabled = !selectedFile || isBusy;
}

function renderJob(job) {
  const statusLabels = {
    queued: 'QUEUED',
    running: 'RUNNING',
    completed: 'DONE',
    failed: 'FAILED'
  };
  setStatus(job.status, statusLabels[job.status] || 'IDLE');
  stageName.textContent = job.stage || 'Processing';
  renderLogs(job.logs || []);

  if (job.status === 'completed') {
    isBusy = false;
    runButton.disabled = !selectedFile;
    buttonLabel.textContent = 'Deobfuscate';
    resultCard.hidden = false;
    resultSize.textContent = 'deobfuscated.lua · ' + formatBytes(job.outputSize || 0);
    downloadLink.href = job.downloadUrl;
    errorCard.hidden = true;
    return true;
  }

  if (job.status === 'failed') {
    isBusy = false;
    runButton.disabled = !selectedFile;
    buttonLabel.textContent = 'Deobfuscate';
    resultCard.hidden = true;
    errorMessage.textContent = job.error || 'The engine stopped without producing an output file.';
    errorCard.hidden = false;
    return true;
  }

  isBusy = true;
  runButton.disabled = true;
  buttonLabel.textContent = job.status === 'queued' ? 'Waiting for engine…' : 'Deobfuscating…';
  resultCard.hidden = true;
  errorCard.hidden = true;
  return false;
}

async function pollJob(jobId) {
  try {
    const response = await fetch('/api/jobs/' + encodeURIComponent(jobId), {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    const job = await response.json();
    if (!response.ok) throw new Error(job.error || 'Unable to read job status.');
    const terminal = renderJob(job);
    if (!terminal) pollTimer = window.setTimeout(() => pollJob(jobId), 900);
  } catch (error) {
    isBusy = false;
    runButton.disabled = !selectedFile;
    buttonLabel.textContent = 'Deobfuscate';
    showLocalError(error.message || 'Connection lost while checking the job.');
  }
}

runButton.addEventListener('click', async () => {
  if (!selectedFile || isBusy) return;
  clearResult();
  isBusy = true;
  runButton.disabled = true;
  buttonLabel.textContent = 'Uploading…';
  stageName.textContent = 'Uploading script';
  setStatus('running', 'UPLOADING');
  consoleLive.textContent = '● UPLOADING';
  consoleLive.className = 'console-live active';
  renderLogs([]);

  const form = new FormData();
  form.append('script', selectedFile, selectedFile.name);

  try {
    const response = await fetch('/api/deobfuscate', {
      method: 'POST',
      body: form,
      headers: { Accept: 'application/json' }
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Upload failed.');
    if (pollTimer) window.clearTimeout(pollTimer);
    pollJob(payload.id);
  } catch (error) {
    isBusy = false;
    runButton.disabled = !selectedFile;
    buttonLabel.textContent = 'Deobfuscate';
    showLocalError(error.message || 'Unable to upload this file.');
  }
});

fileInput.addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  if (file) setSelectedFile(file);
});

for (const eventName of ['dragenter', 'dragover']) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    if (!isBusy) dropZone.classList.add('dragover');
  });
}

for (const eventName of ['dragleave', 'drop']) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragover');
  });
}

dropZone.addEventListener('drop', (event) => {
  if (isBusy) return;
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) {
    setSelectedFile(file);
    fileInput.value = '';
  }
});

setStatus('idle', 'IDLE');
