# Reproducing the Q-Currency Prototype

This guide defines the clean-environment workflow for validating the Q-Currency
protocol implementation, regenerating its local experimental artifacts, and
running the localhost dashboard.

## 1. Environment

The reference execution environment is recorded in
`outputs/metadata/environment.json`. The principal versions are Python 3.12,
Qiskit 2.5.1, Qiskit Aer 0.17.2, FastAPI 0.139.2, Node.js 22 or later, and
pnpm 11.

Create an isolated Python environment from the repository root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e ".[test]"
```

Install the JavaScript dependencies from their lockfiles:

```powershell
Set-Location dashboard
npm ci
Set-Location ..\hardhat
pnpm install --frozen-lockfile
Set-Location ..
```

## 2. Validation matrix

Run the Python protocol and API suite:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Run the production dashboard build and dashboard source checks:

```powershell
Set-Location dashboard
npm test
Set-Location ..
```

Compile and test the Solidity settlement layer:

```powershell
Set-Location hardhat
pnpm run build
pnpm test
pnpm benchmark
Set-Location ..
```

The 16 Python and 17 Solidity tests cover immutable multi-block preparation,
blind one-byte routing, deferred choice, QPS-interface privacy, transcript and
recipient-label tampering, ordered token-specific eligibility, per-block
thresholds, certificate timing, replay resistance, future-effective revocation,
single redemption, the 256-recipient limit, and reserve conservation.

## 3. Local experiment regeneration

The authoritative local experiment configuration is
`configs/experiment.yaml`. It records the seed, calibration conditions, token
sizes, attack strategies, detection/loss conditions, thresholds, repetitions,
and performance settings.

Regenerate the local results:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.run_all
```

The principal generated artifacts are:

| Artifact | Meaning |
| --- | --- |
| `outputs/raw/aer_calibration.json` | Aer-derived conditional outcome probabilities |
| `outputs/processed/size_attack_sweep.csv` | Token size and presentation-strategy results |
| `outputs/processed/recipient_scaling_sweep.csv` | Multi-recipient correctness and conflict summaries for every \(J,N\) pair |
| `outputs/processed/recipient_pair_sweep.csv` | Pairwise conflicts and recipient-label Hamming distances |
| `outputs/processed/recipient_resource_scaling.csv` | Preparation, transcript, and verification scaling |
| `outputs/processed/noise_loss_sweep.csv` | Noise and detection-loss conditions |
| `outputs/processed/threshold_tradeoff.csv` | Availability-security threshold sweep |
| `outputs/processed/direct_throughput.csv` | Direct local-verification measurements |
| `outputs/processed/api_latency.csv` | Local verification and controlled online-delay comparison |
| `outputs/metadata/environment.json` | Runtime, platform, package, and configuration metadata |
| `outputs/figures/` | Regenerated evaluation figures in PNG and PDF |

The committed outputs are the evidence used by the manuscript. Platform,
package, processor, and stochastic differences can change regenerated timing or
sample values. Such differences must be reported rather than silently replacing
the reference evidence.

## 4. Connected FastAPI-to-Hardhat run

Start the API from the repository root:

```powershell
.\.venv\Scripts\python.exe -m uvicorn qcurrency_experiments.server:app --host 127.0.0.1 --port 8765
```

Run the connected flow from another PowerShell window:

```powershell
Set-Location hardhat
pnpm e2e
```

The resulting record is written to
`outputs/processed/e2e_api_hardhat.json`. It prepares five possible recipients,
selects label 3 after preparation, binds the one-byte blind route to per-block
local verification and the Solidity certificate, rejects all four alternative
labels after redemption, and checks reserve conservation.

## 5. Complete local dashboard

With the API running, start the local Hardhat node in a second terminal:

```powershell
Set-Location hardhat
pnpm hardhat node
```

Start the dashboard in a third terminal:

```powershell
Set-Location dashboard
npm run dev
```

Open <http://localhost:3000>. The first action prepares all \(M\) blocks,
deploys the Solidity contract, deposits reserve, binds the ordered recipient
set, and activates the token. Recipient selection is enabled only after this
stage. The second action performs routing, local verification, EIP-712 signing,
Hardhat redemption, competing-label rejection checks, and the reserve-invariant
check. Hardhat is a reproducible local EVM environment; no Besu network is
executed.

## 6. Optional IBM hardware evidence

Install the IBM extra only when hardware access is required:

```powershell
.\.venv\Scripts\python.exe -m pip install -e ".[test,ibm]"
```

Run the local rehearsal before any QPU submission:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.ibm_rehearsal
```

The committed `outputs/processed/ibm_hardware.json` contains non-credential job
metadata, counts, and derived intervals from the completed six-circuit
spot-check. Re-execution requires a separately authorized IBM Quantum account
and can produce different counts because hardware availability and calibration
change over time.

## 7. Integrity and secret handling

The repository must not contain IBM API keys, Qiskit credential stores,
blockchain private keys, `.env` files, virtual environments, dependency
directories, or generated build caches. The repository-level `.gitignore`
excludes these classes of local artifacts.

Before publishing any revision, run:

```powershell
git status --short
git ls-files
```

Inspect the complete tracked-file list and repeat the Python, dashboard, and
Hardhat validation commands. Experimental claims should be changed only when the
corresponding configuration, implementation, raw evidence, processed artifact,
and manuscript statement remain mutually consistent.

## 8. Interpretation limits

The implementation demonstrates a logically separated two-stage protocol and
configurable recipient policy in local processes. It does not physically
validate spacelike separation, independent recipient infrastructure, QPS
hardware protection, bounded revocation-message delivery, wide-area routing
delay, production key custody, Besu deployment, or financial-network
scalability. The empirical attack sweeps do not instantiate protocol-level
unforgeability or privacy parameters.
