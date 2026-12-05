param(
    [Parameter(Mandatory)][ValidateSet('inventory','pick-folder','photo-windows','close-photo')][string]$Operation,
    [int]$RootProcess,
    [string]$FixturePath,
    [string]$KnownProcessIds = '[]',
    [string]$ExistingWindows = '[]'
)
$ErrorActionPreference = 'Stop'
if ($Operation -eq 'inventory') {
    $processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath)
    $descendants = [Collections.Generic.HashSet[int]]::new()
    $null = $descendants.Add($RootProcess)
    do {
        $previous = $descendants.Count
        foreach ($process in $processes) {
            if ($descendants.Contains([int]$process.ParentProcessId)) { $null = $descendants.Add([int]$process.ProcessId) }
        }
    } while ($previous -ne $descendants.Count)
    $tree = @($processes | Where-Object { $descendants.Contains([int]$_.ProcessId) } | Select-Object Name,ProcessId,ParentProcessId,ExecutablePath)
    $volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2 OR DriveType=3' | ForEach-Object { $_.DeviceID + '\' })
    $known = @(ConvertFrom-Json $KnownProcessIds)
    $survivors = @($processes | Where-Object {$known -contains [int]$_.ProcessId} | ForEach-Object {$_.ProcessId})
    [pscustomobject]@{processes=$tree;drives=$volumes;survivors=$survivors} | ConvertTo-Json -Compress -Depth 4
    exit
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class PortableWindows {
  private delegate bool Walker(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Walker fn, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Walker fn, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int length);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd,StringBuilder text,int length);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr h,uint msg,IntPtr w,string l,uint flags,uint time,out IntPtr value);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
  public static IntPtr[] Windows(IntPtr parent) {var list=new List<IntPtr>();Walker f=(h,d)=>{list.Add(h);return true;};if(parent==IntPtr.Zero)EnumWindows(f,IntPtr.Zero);else EnumChildWindows(parent,f,IntPtr.Zero);return list.ToArray();}
  public static int Owner(IntPtr h) {int p;GetWindowThreadProcessId(h,out p);return p;}
  public static string Title(IntPtr h) {var s=new StringBuilder(2048);GetWindowText(h,s,s.Capacity);return s.ToString();}
  public static string Class(IntPtr h) {var s=new StringBuilder(256);GetClassName(h,s,s.Capacity);return s.ToString();}
  public static bool SetText(IntPtr h,string value) {IntPtr result;return SendMessageTimeout(h,12,IntPtr.Zero,value,2,3000,out result)!=IntPtr.Zero&&result!=IntPtr.Zero;}
}
'@
if ($Operation -eq 'pick-folder') {
    if (-not (Test-Path -LiteralPath $FixturePath -PathType Container)) {throw 'The generated fixture directory is missing.'}
    # Select the folder solely in the test Electron PID's named native dialog.
    $until=[DateTime]::UtcNow.AddSeconds(15)
    do {
        $dialog=@([PortableWindows]::Windows([IntPtr]::Zero) | Where-Object {
            [PortableWindows]::Owner($_) -eq $RootProcess -and [PortableWindows]::Class($_) -eq '#32770' -and [PortableWindows]::Title($_) -eq 'Select a folder to index'
        }) | Select-Object -First 1
        if (-not $dialog) {Start-Sleep -Milliseconds 200}
    } until ($dialog -or [DateTime]::UtcNow -gt $until)
    if (-not $dialog) {throw 'The named folder-picker dialog was not found in the test process.'}
    $controls = @([PortableWindows]::Windows($dialog))
    $edits = @($controls | Where-Object {[PortableWindows]::Class($_) -eq 'Edit' -and [PortableWindows]::IsWindowVisible($_)})
    $field = @($edits | Where-Object {[PortableWindows]::GetDlgCtrlID($_) -eq 1148}) | Select-Object -First 1
    if (-not $field -and $edits.Count -eq 1) {$field=$edits[0]}
    if (-not $field) {throw 'The folder edit field could not be identified uniquely.'}
    if (-not [PortableWindows]::SetText($field,$FixturePath)) {throw 'Could not enter the generated fixture path.'}
    $ok=@($controls | Where-Object {[PortableWindows]::Class($_) -eq 'Button' -and [PortableWindows]::GetDlgCtrlID($_) -eq 1}) | Select-Object -First 1
    if (-not $ok) {throw 'The folder picker confirmation button was not found.'}
    $null=[PortableWindows]::PostMessage($ok,245,[IntPtr]::Zero,[IntPtr]::Zero)
    'Selected the generated directory in the native dialog.'
    exit
}
# Track Photos handles without recording unrelated file names or window titles.
$photoIds = @(Get-Process -Name 'Photos','Microsoft.Photos' -ErrorAction SilentlyContinue | ForEach-Object {$_.Id})
$handles = @([PortableWindows]::Windows([IntPtr]::Zero) | Where-Object {
    $photoIds -contains [PortableWindows]::Owner($_) -and [PortableWindows]::IsWindowVisible($_)
})
if ($Operation -eq 'photo-windows') {
    ConvertTo-Json -InputObject @($handles | ForEach-Object {$_.ToInt64()}) -Compress
    exit
}
$old = @(ConvertFrom-Json $ExistingWindows)
$filename = [IO.Path]::GetFileName($FixturePath)
if (-not ($filename -match '^FileOS-proof-[A-Fa-f0-9-]+\.png$')) {throw 'Unexpected test image filename.'}
$closed = $false
$matchedHandle = 0
foreach ($h in $handles) {
    if ($old -contains $h.ToInt64()) {continue}
    $title = [PortableWindows]::Title($h)
    $matched = $title.IndexOf($filename,[StringComparison]::OrdinalIgnoreCase) -ge 0
    if (-not $matched) {
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        try {
            $element=[System.Windows.Automation.AutomationElement]::FromHandle($h)
            $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$filename)
            $matched=$null -ne $element.FindFirst([System.Windows.Automation.TreeScope]::Subtree,$condition)
        } catch { $matched = $false }
    }
    if ($matched -and $photoIds -contains [PortableWindows]::Owner($h)) {
        $closed=[PortableWindows]::PostMessage($h,16,[IntPtr]::Zero,[IntPtr]::Zero)
        $matchedHandle=$h.ToInt64()
        break
    }
}
ConvertTo-Json -InputObject @{identifiedAndClosed=$closed;matchedHandle=$matchedHandle} -Compress
