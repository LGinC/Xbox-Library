#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Bundle,
    [Parameter(Mandatory)][string]$Destination
)

$ErrorActionPreference = 'Stop'
$app = [IO.Path]::GetFileNameWithoutExtension($Bundle)
$temporary = New-Item -ItemType Directory -Path (Join-Path (Split-Path $Bundle) ([IO.Path]::GetRandomFileName()))
$image = Join-Path $temporary "$app.dmg"
try {
    $contents = New-Item -ItemType Directory -Path "$temporary/contents"
    & ditto $Bundle "$contents/$app.app"
    if ($LASTEXITCODE -ne 0) { throw 'Failed to copy the macOS app for the disk image.' }
    New-Item -ItemType SymbolicLink -Path "$contents/Applications" -Target '/Applications' | Out-Null
    Copy-Item -LiteralPath "$PSScriptRoot/../LICENSE", "$PSScriptRoot/../THIRD_PARTY_NOTICES.txt" -Destination $contents
    & hdiutil create -volname $app -srcfolder $contents -fs HFS+ -format UDZO $image
    if ($LASTEXITCODE -ne 0) { throw 'Failed to create the macOS disk image.' }
    & hdiutil verify $image
    if ($LASTEXITCODE -ne 0) { throw 'Failed to verify the macOS disk image.' }
    Move-Item -LiteralPath $image -Destination $Destination -Force
} finally {
    Remove-Item -LiteralPath $temporary -Recurse -Force
}
