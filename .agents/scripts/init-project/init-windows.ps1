# Copyright (c) 2027 fsyyft-ai
# Licensed under the MIT License. See the LICENSE file in the project root.
# SPDX-License-Identifier: MIT

# Run the shared initializer with an installed Python interpreter.
$initializer = Join-Path -Path $PSScriptRoot -ChildPath 'initialize.py'
if (-not (Test-Path -LiteralPath $initializer -PathType Leaf)) {
    Write-Error "Initializer was not found: $initializer" -ErrorAction Continue
    exit 1
}

function Test-PythonCommand {
    param([string]$CommandPath, [string[]]$LauncherArgs)

    $ErrorActionPreference = 'SilentlyContinue'
    & $CommandPath @LauncherArgs --version *> $null
    return ($? -and $LASTEXITCODE -eq 0)
}

# Disable automatic installation in the current and legacy Python launchers.
$previousAutomaticInstall = $env:PYTHON_MANAGER_AUTOMATIC_INSTALL
$previousAllowInstall = $env:PYLAUNCHER_ALLOW_INSTALL
try {
    $env:PYTHON_MANAGER_AUTOMATIC_INSTALL = 'false'
    $env:PYLAUNCHER_ALLOW_INSTALL = $null

    $launcher = Get-Command -Name py -CommandType Application -ErrorAction SilentlyContinue
    if ($launcher -and (Test-PythonCommand -CommandPath $launcher.Path -LauncherArgs @('-3'))) {
        & $launcher.Path -3 $initializer @args
        exit $LASTEXITCODE
    }

    # The App Installer shortcut returns an error when given --version.
    foreach ($python in (Get-Command -Name python -CommandType Application -All -ErrorAction SilentlyContinue)) {
        if (Test-PythonCommand -CommandPath $python.Path) {
            & $python.Path $initializer @args
            exit $LASTEXITCODE
        }
    }

    Write-Error 'Python could not be started. Install Python 3.8 or later and make py or python available on PATH.' -ErrorAction Continue
    exit 1
} finally {
    $env:PYTHON_MANAGER_AUTOMATIC_INSTALL = $previousAutomaticInstall
    $env:PYLAUNCHER_ALLOW_INSTALL = $previousAllowInstall
}
