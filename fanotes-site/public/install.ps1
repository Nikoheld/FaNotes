# Installs FaNotes for this user on Windows 10/11 (x64). In PowerShell or cmd:
#
#   powershell -c "irm https://fanotes.fasrv.ch/install.ps1 | iex"
#
# It downloads the newest stable installer from GitHub, checks its SHA-256, runs it without questions and opens FaNotes.
# No administrator rights are needed, and FaNotes then updates itself. A newer version (a beta) is never replaced by an
# older one, and notes are never touched. Works in Windows PowerShell 5.1. To remove FaNotes: Windows settings, Apps.

& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell redraws its progress bar for every block, which makes a download many times slower.
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $site = if ($env:FANOTES_INSTALL_SITE) { $env:FANOTES_INSTALL_SITE } else { 'https://fanotes.fasrv.ch' }
  $releases = 'https://github.com/Nikoheld/FaNotes/releases/download'
  $german = (Get-UICulture).TwoLetterISOLanguageName -eq 'de'
  function Text($de, $en) { if ($german) { $de } else { $en } }

  # A list that compares in order; a stable release comes after its betas.
  function Rank($version) {
    if ("$version" -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$') { return $null }
    $beta = if ($Matches[4]) { [int]$Matches[4] } else { [int]::MaxValue }
    return [version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], $beta)
  }

  function Installed {
    Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -match '^FaNotes( |$)' -and $_.PSObject.Properties['DisplayVersion'] } |
      Select-Object -First 1
  }

  if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw (Text "Unter Linux: curl -fsSL $site/install.sh | bash" "On Linux: curl -fsSL $site/install.sh | bash") }
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Major -lt 10) { throw (Text 'FaNotes braucht Windows 10 oder 11 mit 64 Bit.' 'FaNotes needs 64-bit Windows 10 or 11.') }

  # Only the address of the newest installer; the download below follows it.
  $request = [Net.HttpWebRequest]::Create("$site/download/windows-installer")
  $request.Method = 'HEAD'
  $request.AllowAutoRedirect = $false
  $request.Timeout = 30000
  $request.UserAgent = 'FaNotes-Install'
  $address = ''
  try { $response = $request.GetResponse(); $address = [string]$response.Headers['Location']; $response.Close() } catch { $address = '' }
  if ($address -notmatch '/v(\d{4}\.\d{1,2}\.\d+)/' -or $address -ne "$releases/v$($Matches[1])/FaNotes-Setup-$($Matches[1])-x64.exe") {
    throw (Text 'Die neueste Version ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.' 'The newest version cannot be reached right now. Please try again in a few minutes.')
  }
  $version = $address.Substring("$releases/v".Length).Split('/')[0]

  $current = Installed
  if ($current -and (Rank $current.DisplayVersion) -and (Rank $current.DisplayVersion) -ge (Rank $version)) {
    Write-Host (Text "FaNotes $($current.DisplayVersion) ist schon installiert und aktuell." "FaNotes $($current.DisplayVersion) is already installed and up to date.")
    return
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) ("fanotes-install-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $setup = Join-Path $work "FaNotes-Setup-$version-x64.exe"
    Write-Host (Text "FaNotes $version wird geladen (etwa 300 MB) ..." "Downloading FaNotes $version (about 300 MB) ...")
    # curl.exe is part of Windows since 2018 and shows how far the download is.
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($curl) {
      # Its bar goes to stderr, which must not count as an error here.
      $ErrorActionPreference = 'Continue'
      & $curl.Source -fL --progress-bar --retry 3 --connect-timeout 20 -o $setup "$site/download/windows-installer"
      $loaded = $LASTEXITCODE -eq 0
      $ErrorActionPreference = 'Stop'
      if (-not $loaded) { Remove-Item $setup -ErrorAction SilentlyContinue }
    }
    if (-not (Test-Path $setup)) { Invoke-WebRequest -UseBasicParsing -Uri "$site/download/windows-installer" -OutFile $setup }
    $sums = Join-Path $work 'SHA256SUMS'
    Invoke-WebRequest -UseBasicParsing -Uri "$releases/v$version/SHA256SUMS" -OutFile $sums
    $name = [regex]::Escape("FaNotes-Setup-$version-x64.exe")
    $expected = Get-Content $sums | ForEach-Object { if ($_ -match "^([0-9a-f]{64}) [ *]$name$") { $Matches[1] } } | Select-Object -First 1
    if (-not $expected -or (Get-FileHash -Algorithm SHA256 $setup).Hash -ne $expected) {
      throw (Text 'Die Pruefsumme stimmt nicht. Es wurde nichts installiert.' 'The checksum does not match. Nothing was installed.')
    }

    # The installer would end a running FaNotes. The user closes it, so nothing unsaved is lost.
    if (Get-Process -Name FaNotes -ErrorAction SilentlyContinue) {
      Write-Host (Text 'FaNotes ist noch offen. Bitte schliesse es, dann geht es weiter ...' 'FaNotes is still open. Please close it to continue ...')
      $until = (Get-Date).AddMinutes(10)
      while (Get-Process -Name FaNotes -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $until) { throw (Text 'FaNotes ist noch offen. Es wurde nichts installiert.' 'FaNotes is still open. Nothing was installed.') }
        Start-Sleep -Seconds 1
      }
    }

    Write-Host (Text 'FaNotes wird installiert ...' 'Installing FaNotes ...')
    $process = Start-Process -FilePath $setup -ArgumentList '/S' -PassThru
    $null = $process.Handle
    $process.WaitForExit()
    $current = Installed
    if ($process.ExitCode -ne 0 -or -not $current -or $current.DisplayVersion -ne $version) {
      throw (Text "Die Installation ist fehlgeschlagen (Code $($process.ExitCode))." "The installation failed (code $($process.ExitCode)).")
    }
  } finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
  }

  Write-Host (Text "Fertig: FaNotes $version ist installiert. Du findest es im Startmenue." "Done: FaNotes $version is installed. You find it in the Start menu.")
  $start = Join-Path ([Environment]::GetFolderPath('Programs')) 'FaNotes.lnk'
  if ((Test-Path $start) -and -not $env:CI) { Start-Process $start }
}
