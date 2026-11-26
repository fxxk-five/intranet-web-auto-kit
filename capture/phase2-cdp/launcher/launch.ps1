# 内网业务一键录制启动器（纯明文 PowerShell 5.1，零外部依赖，兼容 Win10 / Win11 Edge 与 Chrome）
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$recorderHtml = Join-Path $scriptDir 'recorder.html'
$configFile = Join-Path $rootDir '网址配置.txt'

if (-not (Test-Path -LiteralPath $recorderHtml)) {
  Write-Host '错误：缺少内部文件 _internal\recorder.html，请把整个文件夹完整解压后再双击运行！' -ForegroundColor Red
  exit 1
}

# 1. 读取可选网址与任务提示配置
$defaultUrl = ''
$taskHint = ''
if (Test-Path -LiteralPath $configFile) {
  $lines = Get-Content -LiteralPath $configFile -Encoding UTF8 -ErrorAction SilentlyContinue
  foreach ($rawLine in $lines) {
    $line = $rawLine.Trim()
    if (-not $line -or $line.StartsWith('#')) { continue }
    if ($line -match '^(?:网址|URL)\s*=\s*(.*)$') {
      $defaultUrl = $Matches[1].Trim()
    } elseif ($line -match '^(?:提示|TASK)\s*=\s*(.*)$') {
      $taskHint = $Matches[1].Trim()
    }
  }
}

# 2. 自动查找系统自带 Microsoft Edge 或 Google Chrome
function Find-ChromiumBrowser {
  $candidates = @(
    "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles(x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}

$browserExe = Find-ChromiumBrowser
if (-not $browserExe) {
  Write-Host '未在本机找到 Microsoft Edge 或 Google Chrome 浏览器，请联系技术人员。' -ForegroundColor Red
  exit 1
}

# 3. 分配本机空闲端口（仅监听 127.0.0.1）
$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()

# 4. 创建一次性隔离浏览器目录，并把默认下载路径直接设为员工【桌面】
$desktopDir = [Environment]::GetFolderPath('Desktop')
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 6))
$tmpProfile = Join-Path $env:TEMP ("intranet-rec-" + $stamp)
$defaultProfileDir = Join-Path $tmpProfile 'Default'
New-Item -ItemType Directory -Path $defaultProfileDir -Force | Out-Null

if ($desktopDir -and (Test-Path -LiteralPath $desktopDir)) {
  $prefsObj = @{
    download = @{
      default_directory = $desktopDir
      prompt_for_download = $false
      directory_upgrade = $true
    }
    savefile = @{
      default_directory = $desktopDir
    }
  }
  $prefsJson = $prefsObj | ConvertTo-Json -Depth 4 -Compress
  [System.IO.File]::WriteAllText((Join-Path $defaultProfileDir 'Preferences'), $prefsJson, (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '  正在打开【内网业务一键录制助手】浏览器窗口，请稍等...' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan

$browserArgs = @(
  "--remote-debugging-port=$port",
  '--remote-allow-origins=*',
  "--user-data-dir=`"$tmpProfile`"",
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-default-apps',
  '--new-window',
  'about:blank'
)

$proc = Start-Process -FilePath $browserExe -ArgumentList $browserArgs -PassThru

# 5. 等待浏览器本地录制通道就绪
$wsUrl = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 250
  try {
    $ver = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 2
    if ($ver -and $ver.webSocketDebuggerUrl) {
      $wsUrl = [string]$ver.webSocketDebuggerUrl
      break
    }
  } catch {}
  if ($proc.HasExited) { break }
}

if (-not $wsUrl) {
  Write-Host '浏览器启动超时或被安全软件拦截，请关闭后重试或联系技术人员。' -ForegroundColor Red
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $tmpProfile -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}

# 6. 组装录制控制台 URL（将配置参数编码进 URL Hash，避免任何明文落盘）
$cfgObj = @{
  wsUrl = $wsUrl
  defaultUrl = $defaultUrl
  taskHint = $taskHint
  desktopDir = $desktopDir
}
$cfgJson = $cfgObj | ConvertTo-Json -Compress
$cfgB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($cfgJson)).Replace('+', '-').Replace('/', '_').TrimEnd('=')
$recorderUri = ([System.Uri]::new($recorderHtml)).AbsoluteUri + '#cfg=' + $cfgB64

# 7. 通过本地 CDP 在刚刚打开的录制窗口内打开控制台页（无需额外进程）
function Open-TargetViaCdp([string]$browserWsUrl, [string]$targetUrl) {
  try {
    $cws = New-Object System.Net.WebSockets.ClientWebSocket
    $cts = New-Object System.Threading.CancellationTokenSource(5000)
    $cws.ConnectAsync([System.Uri]$browserWsUrl, $cts.Token).GetAwaiter().GetResult()
    $payload = (@{ id = 1; method = 'Target.createTarget'; params = @{ url = $targetUrl } } | ConvertTo-Json -Compress)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    $seg = New-Object System.ArraySegment[byte]($bytes, 0, $bytes.Length)
    $cws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult()
    $buf = New-Object byte[] 4096
    $rseg = New-Object System.ArraySegment[byte]($buf, 0, $buf.Length)
    $null = $cws.ReceiveAsync($rseg, $cts.Token).GetAwaiter().GetResult()
    $cws.Dispose()
    return $true
  } catch {
    return $false
  }
}

$opened = Open-TargetViaCdp -browserWsUrl $wsUrl -targetUrl $recorderUri
if (-not $opened) {
  Start-Process -FilePath $browserExe -ArgumentList @("--user-data-dir=`"$tmpProfile`"", "`"$recorderUri`"") | Out-Null
}

Write-Host ''
Write-Host '  录制窗口已经打开！请直接在浏览器窗口里操作。' -ForegroundColor Green
Write-Host '  操作完成并关闭录制浏览器后，本窗口会自动清理临时缓存并关闭。' -ForegroundColor Yellow
Write-Host ''

# 8. 等待录制浏览器完全退出后，自动销毁一次性临时目录（零明文缓存残留）
try {
  while ($true) {
    Start-Sleep -Milliseconds 800
    try {
      $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 1
    } catch {
      if ($proc.HasExited) { break }
      Start-Sleep -Milliseconds 600
      try {
        $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 1
      } catch {
        break
      }
    }
  }
} finally {
  Start-Sleep -Milliseconds 800
  for ($retry = 0; $retry -lt 5; $retry++) {
    if (-not (Test-Path -LiteralPath $tmpProfile)) { break }
    try {
      Remove-Item -LiteralPath $tmpProfile -Recurse -Force -ErrorAction Stop
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
}
