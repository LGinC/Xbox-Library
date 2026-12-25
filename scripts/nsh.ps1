#Requires -Version 7.0
param(
    [ValidateSet('run', 'build', 'check', 'test', 'desktop-test', 'windows-test', 'package', 'lint', 'cache')]
    [string]$Action = 'run',
    [ValidateSet('windows', 'macos', 'linux', 'ios', 'ios-simulator', 'android')]
    [string]$Target,
    [Parameter(ValueFromRemainingArguments)]
    [string[]]$NshArgs = @()
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$manifest = 'ext/xbox-native/Cargo.toml'
$cargoHome = if ([string]::IsNullOrWhiteSpace($env:CARGO_HOME)) { Join-Path $HOME '.cargo' } else { $env:CARGO_HOME }
$defaults = @{
    CARGO_TARGET_DIR = Join-Path $cargoHome 'targets/nsh-0.10'
    CARGO_INCREMENTAL = '0'
    CARGO_BUILD_JOBS = '2'
    CARGO_PROFILE_DEV_DEBUG = '0'
    CARGO_PROFILE_TEST_DEBUG = '0'
}
if ($IsWindows) {
    $desktopTarget = 'windows'
    $nshName = 'nsh.exe'
    $defaults.RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-msvc'
} elseif ($IsMacOS) {
    $desktopTarget = 'macos'
    $nshName = 'nsh'
} elseif ($IsLinux) {
    $desktopTarget = 'linux'
    $nshName = 'nsh'
} else {
    throw 'Unsupported desktop platform. Use Windows, macOS, or Linux.'
}
$target = if ($Target) { $Target.ToLowerInvariant() } else { $desktopTarget }

function Get-PackagedExecutablePath([string]$directory) {
    $path = switch ($target) {
        'windows' { [IO.Path]::Combine($project, $directory, $app, "$app.exe") }
        'linux'   { [IO.Path]::Combine($project, $directory, $app, $executable) }
        'macos'   { [IO.Path]::Combine($project, $directory, "$app.app", 'Contents', 'MacOS', $executable) }
    }
    [IO.Path]::GetFullPath($path)
}

$previous = @{}
Push-Location -LiteralPath $project
try {
    foreach ($key in $defaults.Keys) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ([string]::IsNullOrWhiteSpace($value)) {
            $previous[$key] = $value
            Set-Item "Env:$key" $defaults[$key]
        }
    }
    $command = Get-Command $nshName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $nsh = if ($command) { $command.Source } else { Join-Path $HOME ".nsh/sdk/0.10.1/bin/$nshName" }
    if ($Action -notin 'lint', 'cache' -and -not (Test-Path -LiteralPath $nsh)) {
        throw "Install NSH 0.10.1 and add $nshName to PATH. See https://nsh.dev/docs/installation"
    }
    switch ($Action) {
        'run'          {
            $runTarget = if ($target -eq 'ios-simulator') { 'ios' } else { $target }
            & $nsh run --target $runTarget @NshArgs
        }
        'build'        { & $nsh build }
        'check'        { & $nsh check }
        'test'         { & $nsh test }
        'desktop-test' { & $nsh test tests/App.test.tsx --target $desktopTarget --headless }
        'windows-test' {
            if (-not $IsWindows) { throw 'windows-test requires a Windows host. Use desktop-test on this platform.' }
            & $nsh test tests/App.test.tsx --target windows --headless
        }
        'package'      {
            $notices = @('LICENSE')
            if ($target -in 'android', 'ios', 'ios-simulator') {
                $output = "dist/$target"
                $packageArgs = @()
                if ($target -eq 'android' -and -not ($NshArgs -match '^--abi(?:=|$)')) {
                    $packageArgs += '--abi', 'arm64-v8a'
                }
                $packageArgs += $NshArgs
                & $nsh package --target $target -o $output @packageArgs
                if ($LASTEXITCODE -eq 0) {
                    # Keep notices beside signed artifacts so their signatures remain intact.
                    foreach ($notice in $notices) {
                        Copy-Item -LiteralPath (Join-Path $project $notice) -Destination (Join-Path $project $output)
                    }
                }
                break
            }
            $app = (Get-Content -LiteralPath 'nsh.json' -Raw | ConvertFrom-Json).name
            $executable = if ($target -eq 'windows') { $app } else { $app -creplace '[^A-Za-z0-9]', '' }
            if (-not $executable) { $executable = 'App' }
            # NSH clears the destination before it discovers a locked executable.
            $running = @(Get-Process -Name $executable -ErrorAction SilentlyContinue | ForEach-Object {
                try { $_.Path } catch { }
            })
            $output = 'dist'
            if ($running -contains (Get-PackagedExecutablePath $output)) {
                $output = 'dist/latest'
                if ($running -contains (Get-PackagedExecutablePath $output)) {
                    throw 'Both package directories are running. Close one copy before packaging.'
                }
            }
            & $nsh package --target $target -o $output @NshArgs
            if ($LASTEXITCODE -eq 0) {
                # Do not alter a macOS app after NSH signs it.
                $packageDirectory = if ($target -eq 'macos' -and ($NshArgs -match '^--sign(?:=|$)')) {
                    $output
                } elseif ($target -eq 'macos') {
                    "$output/$app.app/Contents/Resources"
                } else {
                    "$output/$app"
                }
                foreach ($notice in $notices) {
                    Copy-Item -LiteralPath (Join-Path $project $notice) -Destination $packageDirectory
                }
                if ($target -eq 'windows') {
                    $archive = Join-Path $project "$output/$app.zip"
                    $zip = [IO.Compression.ZipFile]::Open($archive, 'Update')
                    try {
                        foreach ($notice in $notices) {
                            $zip.GetEntry("$app/$notice")?.Delete()
                            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $project $notice), "$app/$notice")
                        }
                    } finally { $zip.Dispose() }
                    if ($output -ne 'dist') {
                        Move-Item -LiteralPath $archive -Destination "dist/$app.zip" -Force
                    }
                } elseif ($target -eq 'linux') {
                    $archive = Join-Path $project "$output/$app.tar.gz"
                    $temporaryArchive = "$archive.$([Guid]::NewGuid().ToString('N')).tmp"
                    try {
                        & tar -czf $temporaryArchive -C $output -- $app
                        if ($LASTEXITCODE -ne 0) { throw 'Failed to include license notices in the Linux archive.' }
                        Move-Item -LiteralPath $temporaryArchive -Destination $archive -Force
                        if ($output -ne 'dist') {
                            Move-Item -LiteralPath $archive -Destination "dist/$app.tar.gz" -Force
                        }
                    } finally {
                        if (Test-Path -LiteralPath $temporaryArchive) { Remove-Item -LiteralPath $temporaryArchive -Force }
                    }
                } elseif ($target -eq 'macos') {
                    $temporary = New-Item -ItemType Directory -Path "$output/$([IO.Path]::GetRandomFileName())"
                    $image = Join-Path $temporary "$app.dmg"
                    try {
                        $contents = New-Item -ItemType Directory -Path "$temporary/contents"
                        & ditto "$output/$app.app" "$contents/$app.app"
                        if ($LASTEXITCODE -ne 0) { throw 'Failed to copy the macOS app for the disk image.' }
                        New-Item -ItemType SymbolicLink -Path "$contents/Applications" -Target '/Applications' | Out-Null
                        Copy-Item -LiteralPath $notices -Destination $contents
                        & hdiutil create -volname $app -srcfolder $contents -fs HFS+ -format UDZO $image
                        if ($LASTEXITCODE -ne 0) { throw 'Failed to create the macOS disk image.' }
                        & hdiutil verify $image
                        if ($LASTEXITCODE -ne 0) { throw 'Failed to verify the macOS disk image.' }
                        Move-Item -LiteralPath $image -Destination "dist/$app.dmg" -Force
                    } finally {
                        Remove-Item -LiteralPath $temporary -Recurse -Force
                    }
                }
            }
        }
        'lint'         {
            cargo fmt --manifest-path $manifest --check
            if ($LASTEXITCODE -eq 0) {
                cargo clippy --manifest-path $manifest --locked --all-targets -- -D warnings
            }
        }
        'cache'        {
            Write-Output "CARGO_TARGET_DIR = $env:CARGO_TARGET_DIR"
            cargo cache -i
        }
    }
    $code = $LASTEXITCODE
} finally {
    foreach ($key in $previous.Keys) {
        if ($null -eq $previous[$key]) { Remove-Item -LiteralPath "Env:$key" }
        else { Set-Item -LiteralPath "Env:$key" -Value $previous[$key] }
    }
    Pop-Location
}
exit $code
