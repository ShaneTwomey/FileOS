$ErrorActionPreference='Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  npm.cmd ci
  if($LASTEXITCODE){throw 'npm ci failed'}
  & ./build/prepare.ps1
  node node_modules/electron/install.js
  if($LASTEXITCODE){throw 'Electron download failed'}
  & ./node_modules/.bin/electron-builder.cmd --win portable --x64 --config.electronDist=node_modules/electron/dist
  if($LASTEXITCODE){throw 'Packaging failed'}
} finally { Pop-Location }
