[CmdletBinding()]
param(
    [ValidateSet(4, 7)]
    [int[]]$ValidatorCounts = @(4, 7),
    [ValidateRange(1, 1000)]
    [int]$LatencyRepetitions = 50,
    [ValidateRange(0, 100)]
    [int]$LatencyWarmups = 5,
    [ValidateRange(1, 1000)]
    [int]$ThroughputRepetitions = 10,
    [ValidateRange(0, 100)]
    [int]$ThroughputWarmups = 2,
    [ValidateRange(30000, 1800000)]
    [int]$ReadinessTimeoutMs = 600000
)

$ErrorActionPreference = "Stop"

function Invoke-NativeChecked {
    param(
        [Parameter(Mandatory = $true)]
        [string]$FilePath,
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments
    )
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Native command failed with exit code ${LASTEXITCODE}: $FilePath $($Arguments -join ' ')"
    }
}

$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$hardhatRoot = Join-Path $repositoryRoot "hardhat"
$hardhatExecutable = Join-Path $hardhatRoot "node_modules\.bin\hardhat.cmd"
$composeFile = Join-Path $PSScriptRoot "docker-compose.yml"
$pythonExecutable = Join-Path $repositoryRoot ".venv\Scripts\python.exe"
$outputRoot = Join-Path $repositoryRoot "outputs\processed"
$logRoot = Join-Path $repositoryRoot "outputs\logs"

if (-not (Test-Path -LiteralPath $pythonExecutable)) {
    throw "Create the repository .venv and install the Python dependencies before running this script."
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker is required for the Besu QBFT experiment."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js is required for the Besu QBFT experiment."
}
if (-not (Test-Path -LiteralPath $hardhatExecutable)) {
    throw "Install the locked Hardhat dependencies before running the Besu experiment."
}

$previousPythonPath = $env:PYTHONPATH
$env:PYTHONPATH = Join-Path $repositoryRoot "src"

New-Item -ItemType Directory -Path $outputRoot, $logRoot -Force | Out-Null
$previousBesuOutputs = @(Get-ChildItem -LiteralPath $outputRoot -File | Where-Object {
    $_.Name -like 'besu_*'
})
if ($previousBesuOutputs.Count -gt 0) {
    $archiveRoot = Join-Path $repositoryRoot (
        'outputs\archive\besu-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
    )
    New-Item -ItemType Directory -Path $archiveRoot -Force | Out-Null
    foreach ($previousOutput in $previousBesuOutputs) {
        Move-Item -LiteralPath $previousOutput.FullName -Destination $archiveRoot
    }
}
$apiStandardOutput = Join-Path $logRoot "besu-api.stdout.log"
$apiStandardError = Join-Path $logRoot "besu-api.stderr.log"
$apiProcess = Start-Process `
    -FilePath $pythonExecutable `
    -ArgumentList @(
        "-m", "uvicorn", "qcurrency_experiments.server:app",
        "--host", "127.0.0.1", "--port", "8765"
    ) `
    -WorkingDirectory $repositoryRoot `
    -RedirectStandardOutput $apiStandardOutput `
    -RedirectStandardError $apiStandardError `
    -WindowStyle Hidden `
    -PassThru

try {
    $apiReady = $false
    for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:8765/health" -TimeoutSec 2
            if ($health.status -eq "ok") {
                $apiReady = $true
                break
            }
        }
        catch {
        }
        Start-Sleep -Seconds 1
    }
    if (-not $apiReady) {
        throw "The FastAPI protocol service did not become ready within 60 seconds."
    }

    foreach ($validatorCount in $ValidatorCounts) {
        Push-Location $hardhatRoot
        try {
            Invoke-NativeChecked -FilePath "node" -Arguments @(
                "..\besu\scripts\setup-network.mjs", "--validators", [string]$validatorCount
            )
        }
        finally {
            Pop-Location
        }

        $composeArguments = @("compose", "-f", $composeFile)
        if ($validatorCount -eq 7) {
            $composeArguments += @("--profile", "v7")
        }
        $composeArguments += @("up", "-d")
        Invoke-NativeChecked -FilePath "docker" -Arguments $composeArguments

        try {
            $env:BESU_VALIDATORS = [string]$validatorCount
            $env:BESU_READINESS_TIMEOUT_MS = [string]$ReadinessTimeoutMs
            Invoke-NativeChecked -FilePath "node" -Arguments @(
                (Join-Path $PSScriptRoot "scripts\wait-ready.mjs")
            )

            Push-Location $hardhatRoot
            try {
                Invoke-NativeChecked -FilePath $hardhatExecutable -Arguments @(
                    "run", "scripts/besu-smoke.ts", "--network", "besu"
                )

                $env:BESU_REPETITIONS = [string]$LatencyRepetitions
                $env:BESU_WARMUPS = [string]$LatencyWarmups
                Invoke-NativeChecked -FilePath $hardhatExecutable -Arguments @(
                    "run", "scripts/besu-benchmark.ts", "--network", "besu"
                )

                $env:BESU_THROUGHPUT_REPETITIONS = [string]$ThroughputRepetitions
                $env:BESU_THROUGHPUT_WARMUPS = [string]$ThroughputWarmups
                Invoke-NativeChecked -FilePath $hardhatExecutable -Arguments @(
                    "run", "scripts/besu-throughput.ts", "--network", "besu"
                )

                Invoke-NativeChecked -FilePath $hardhatExecutable -Arguments @(
                    "run", "scripts/besu-fault.ts", "--network", "besu"
                )
            }
            finally {
                Pop-Location
            }
        }
        finally {
            & docker compose -f $composeFile --profile v7 down --remove-orphans
            if ($LASTEXITCODE -ne 0) {
                Write-Warning "Docker cleanup returned exit code $LASTEXITCODE."
            }
        }
    }

    $evidenceNames = @($ValidatorCounts | ForEach-Object {
        $suffix = "validators$_"
        @(
            "besu_smoke_${suffix}.json",
            "besu_latency_raw_${suffix}.csv",
            "besu_latency_summary_${suffix}.json",
            "besu_throughput_batches_${suffix}.csv",
            "besu_throughput_transactions_${suffix}.csv",
            "besu_throughput_summary_${suffix}.json",
            "besu_fault_${suffix}.json"
        )
    }) | Sort-Object
    $evidenceFiles = @($evidenceNames | ForEach-Object {
        $evidencePath = Join-Path $outputRoot $_
        if (-not (Test-Path -LiteralPath $evidencePath)) {
            throw "Expected Besu evidence file is missing: $_"
        }
        Get-Item -LiteralPath $evidencePath
    })
    $sourceRelativePaths = @(
        'besu/docker-compose.yml',
        'besu/run-experiments.ps1',
        'besu/scripts/setup-network.mjs',
        'besu/scripts/wait-ready.mjs',
        'configs/experiment.yaml',
        'src/qcurrency_experiments/besu_evidence.py',
        'hardhat/contracts/QCurrencySettlement.sol',
        'hardhat/hardhat.config.ts',
        'hardhat/package.json',
        'hardhat/pnpm-lock.yaml',
        'hardhat/scripts/besu-smoke.ts',
        'hardhat/scripts/besu-benchmark.ts',
        'hardhat/scripts/besu-throughput.ts',
        'hardhat/scripts/besu-fault.ts'
    )
    $sourceFiles = @($sourceRelativePaths | ForEach-Object {
        $sourcePath = Join-Path $repositoryRoot $_
        if (-not (Test-Path -LiteralPath $sourcePath)) {
            throw "Manifest source file is missing: $_"
        }
        $sourceItem = Get-Item -LiteralPath $sourcePath
        $sourceHash = Get-FileHash -Algorithm SHA256 -LiteralPath $sourcePath
        [ordered]@{
            path = $_
            bytes = $sourceItem.Length
            sha256 = $sourceHash.Hash
        }
    })
    $gitMetadataAvailable = Test-Path -LiteralPath (Join-Path $repositoryRoot '.git')
    $gitCommit = $null
    $workingTreeDirty = $null
    if ($gitMetadataAvailable) {
        $gitCommit = (git -C $repositoryRoot rev-parse HEAD).Trim()
        $gitStatus = @(git -C $repositoryRoot status --short)
        $workingTreeDirty = $gitStatus.Count -gt 0
    }
    $manifest = [ordered]@{
        generatedAt = (Get-Date).ToUniversalTime().ToString("o")
        validatorCounts = $ValidatorCounts
        latencyRepetitions = $LatencyRepetitions
        latencyWarmups = $LatencyWarmups
        throughputRepetitions = $ThroughputRepetitions
        throughputWarmups = $ThroughputWarmups
        readinessTimeoutMs = $ReadinessTimeoutMs
        repositoryCommit = $gitCommit
        workingTreeDirty = $workingTreeDirty
        sourceFiles = $sourceFiles
        evidenceFiles = @($evidenceFiles | ForEach-Object {
            $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName
            [ordered]@{
                name = $_.Name
                bytes = $_.Length
                sha256 = $hash.Hash
            }
        })
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content `
        -LiteralPath (Join-Path $outputRoot "besu_experiment_manifest.json") `
        -Encoding utf8
    Invoke-NativeChecked -FilePath $pythonExecutable -Arguments @(
        "-m", "qcurrency_experiments.besu_evidence",
        "--repository-root", $repositoryRoot
    )
}
finally {
    if ($apiProcess -and -not $apiProcess.HasExited) {
        Stop-Process -Id $apiProcess.Id
    }
    Remove-Item Env:BESU_VALIDATORS -ErrorAction SilentlyContinue
    Remove-Item Env:BESU_REPETITIONS -ErrorAction SilentlyContinue
    Remove-Item Env:BESU_WARMUPS -ErrorAction SilentlyContinue
    Remove-Item Env:BESU_THROUGHPUT_REPETITIONS -ErrorAction SilentlyContinue
    Remove-Item Env:BESU_THROUGHPUT_WARMUPS -ErrorAction SilentlyContinue
    Remove-Item Env:BESU_READINESS_TIMEOUT_MS -ErrorAction SilentlyContinue
    if ($null -eq $previousPythonPath) {
        Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue
    }
    else {
        $env:PYTHONPATH = $previousPythonPath
    }
}
