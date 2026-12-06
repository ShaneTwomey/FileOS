param([string]$Modules, [string]$Zip)
$ErrorActionPreference = 'Stop'
$sourceDir = Split-Path -Parent $PSScriptRoot
if (!$Modules) { $Modules = Join-Path $sourceDir 'node_modules' }
$vendorDir = Join-Path $sourceDir 'renderer/vendor'
$licenseDir = Join-Path $sourceDir 'licenses'
$runtimeDir = Join-Path $sourceDir 'runtime'
New-Item -Force -ItemType Directory -Path $vendorDir,$licenseDir,$runtimeDir | Out-Null
Copy-Item "$Modules/d3/dist/d3.min.js" $vendorDir
Copy-Item "$Modules/d3/LICENSE" "$licenseDir/D3.txt"
$sublicenses = @(Get-ChildItem -Path "$Modules/d3-*" -Directory) + @(Get-Item "$Modules/internmap","$Modules/delaunator","$Modules/robust-predicates")
foreach ($pkg in $sublicenses) {
  $license = Join-Path $pkg.FullName 'LICENSE'
  if (Test-Path $license) { Copy-Item -LiteralPath $license -Destination (Join-Path $licenseDir ($pkg.Name+'.txt')) }
}
Copy-Item "$Modules/lucide-static/LICENSE" "$licenseDir/Lucide.txt"
Copy-Item "$Modules/@fontsource/inter/LICENSE" "$licenseDir/Inter.txt"
foreach($weight in 400,500,600,700) { Copy-Item "$Modules/@fontsource/inter/files/inter-latin-$weight-normal.woff2" $vendorDir }
$icons = 'panels-top-left','hard-drive','folders','network','chart-no-axes-combined','layout-dashboard','chart-pie','clock-3','copy','bookmark','layers-3','settings-2','folder-plus','search','panel-right','panel-left','plus','x','chevron-right','chevron-left','folder','file','file-text','image','music','film','code-2','archive','database','check','circle-dot','circle-help','list','grid-2x2','list-tree','download','sliders-horizontal','arrow-up-right','external-link','link-2','tag','pencil','refresh-cw','pause','play','square','monitor','folder-open','arrow-up','chevrons-up-down','activity','calendar-days','house','command','list-filter','circle-check','hard-drive-download','layers','chart-column','hash','ellipsis','shield-check','book-open','chart-bar','boxes','maximize-2','check-check','circle','triangle-alert','file-search','library-big','files','scan-line','mouse-pointer-2','folder-tree','arrow-right','arrow-left','arrow-down','panel-right-close','grip-vertical','save','trash-2','minus','git-fork','unplug','info','laptop','list-ordered','history','circle-plus','rotate-ccw','layout-grid','map','loader-circle','share-2'
$symbols = foreach($icon in $icons){ $f=Join-Path "$Modules/lucide-static/icons" "$icon.svg"; if(Test-Path $f){$svg=[xml](Get-Content -Raw -LiteralPath $f); '<symbol id="i-'+$icon+'" viewBox="0 0 24 24">'+$svg.svg.InnerXml+'</symbol>'} }
Set-Content -Encoding utf8 -LiteralPath "$vendorDir/icons.svg" -Value ('<svg xmlns="http://www.w3.org/2000/svg">'+($symbols -join '')+'</svg>')
# Read a plain string so PowerShell cannot serialize file-provider metadata or local paths.
$iconMarkup = [System.IO.File]::ReadAllText("$vendorDir/icons.svg")
$iconJson = ConvertTo-Json -Compress -InputObject $iconMarkup
if ((ConvertFrom-Json -InputObject $iconJson) -isnot [string]) {
  throw 'The generated icon script must contain only the SVG string.'
}
Set-Content -Encoding utf8 -LiteralPath "$vendorDir/icons.js" -Value ("document.getElementById('icon-defs').innerHTML = " + $iconJson + ';')
if (!$Zip) { $Zip=Join-Path $runtimeDir 'python-bin.zip'; curl.exe -fLsS --retry 3 'https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip' -o $Zip; if($LASTEXITCODE){throw 'Python download failed'} }
$checksum = [System.Security.Cryptography.SHA256]::Create()
$archive = [System.IO.File]::OpenRead((Resolve-Path -LiteralPath $Zip).Path)
try {
  $digest = [BitConverter]::ToString($checksum.ComputeHash($archive)).Replace('-', '')
} finally {
  $archive.Dispose()
  $checksum.Dispose()
}
if ($digest -ne '76F238F606250C87C6BEAC75DCCD35EE99070A13490555936ABB6CB64ECCE3D0') {
  throw 'Python archive checksum mismatch'
}
& tar.exe -xf $Zip -C $runtimeDir
if ($LASTEXITCODE) { throw 'Python archive extraction failed' }
Set-Content -LiteralPath "$runtimeDir/python313._pth" -Encoding ascii -Value @('python313.zip','.','../backend')
if ((Split-Path -Parent $Zip) -eq $runtimeDir) {Remove-Item -LiteralPath $Zip}
