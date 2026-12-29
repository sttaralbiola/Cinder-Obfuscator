# Sttar Deobfuscator

A mobile-friendly web interface for the [Luraph v15 deobfuscator](https://github.com/caomod2077/Deobfuscator-Luraph-V15).

## Features

- One .lua or .txt upload (5 MB maximum).
- One deobfuscate action.
- Live log output streamed from the actual engine process.
- Downloadable deobfuscated.lua output when the engine exits successfully.
- Visible engine error output when a run fails.
- A single worker and short-lived job files to limit resource usage on a small Render instance.

## Deployment

This folder is configured as a Docker web service. Use SttarDeobfuscator as Render's root directory and deploy the sttar-deobfuscator-web branch.

The Docker build checks that the upstream Windows Luau and luau-ast binaries can run under Wine. The app requires Node.js 22, Python 3.10+, and Wine in the container.

## Engine support

The upstream project's primary target is Luraph v15. The upstream README describes v14.7 as partial and v14.8/v14.9 as experimental. Deobfuscation is not guaranteed for every protected script. A successful run means the engine generated an output file; review reconstructed code before relying on it.

Large scripts can take several minutes. The server enforces a 20-minute maximum job time. Free Render instances have limited CPU and memory, so very large scripts may time out or exceed available resources.

## Upstream source and license

The engine is cloned at build time from commit d941f25ccc8c6d0cd519aeaf00433dbba96c554b of [caomod2077/Deobfuscator-Luraph-V15](https://github.com/caomod2077/Deobfuscator-Luraph-V15). That upstream repository includes its MIT license. This web wrapper is maintained separately in this folder.
