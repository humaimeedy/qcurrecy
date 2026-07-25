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

These suites cover immutable preparation, blind one-time routing, recipient
privacy at the QPS interface, recipient-dependent evidence, transcript
tampering, token-specific eligibility, certificate timing, replay resistance,
future-effective revocation, and reserve conservation.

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
`outputs/processed/e2e_api_hardhat.json`. It binds the Python preparation and
blind route to recipient-local verification and the Solidity redemption while
checking that deposited reserve equals available reserve plus active-token value
plus settled value.

## 5. Local dashboard

With the API running, start the dashboard:

```powershell
Set-Location dashboard
npm run dev
```

Open <http://localhost:3000>. A successful live run executes the actual local
API endpoints. The contract, performance, and IBM panels display committed
evidence and clearly distinguish it from the current live API session.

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

The implementation demonstrates a logically separated two-stage protocol in a
single experimental process. It does not physically validate spacelike
separation, independent recipient infrastructure, QPS hardware protection,
bounded revocation-message delivery, wide-area routing delay, production key
custody, or financial-network scalability. The empirical attack sweeps do not
instantiate the protocol-level unforgeability or privacy parameters.
