# Q-Currency Research Prototype

This repository contains the complete reproducible prototype and evaluation
package for **Q-Currency: A Reserve-Backed Quantum S-Token Architecture for
Permissioned Blockchain Settlement**.

Q-Currency combines a practical two-recipient QT1 S-token flow with a
reserve-backed permissioned settlement contract. A token is prepared before
payment, the holder later selects one eligible recipient through a blind
one-time routing instruction, the selected recipient verifies the presentation
locally, and the blockchain enforces reserve conservation and one canonical
redemption.

The repository includes the Python/Qiskit simulation, FastAPI protocol service,
Solidity contract, Hardhat tests and benchmarks, the connected API-to-contract
run, a localhost dashboard, saved experimental outputs, and the limited IBM
Quantum hardware evidence reported by the study.

## Research scope

This is a research prototype, not a production payment network. It evaluates:

- immutable QT1 Stage-I preparation and one-time blind Stage-II routing;
- honest, Breidbart, and random presentation strategies;
- controlled noise, loss, token-size, and threshold conditions;
- recipient-local verification without a presentation-time shared-state lookup;
- token-specific recipient policy, replay protection, revocation-safe claiming,
  and reserve conservation in Solidity;
- Python API latency and verification throughput;
- contract gas use and a connected FastAPI-to-Hardhat redemption; and
- shallow BB84 and Breidbart primitives on IBM Quantum hardware.

It does not demonstrate physical multi-site separation, production key custody,
wide-area quantum networking, financial-scale throughput, or a complete
cryptographic security proof.

## Repository structure

| Path | Purpose |
| --- | --- |
| `src/qcurrency_experiments/` | QT1 model, Qiskit Aer calibration, simulation, FastAPI service, statistics, plots, benchmarks, and optional IBM scripts |
| `tests/` | Python protocol, API, privacy, tampering, and IBM result-validation tests |
| `configs/experiment.yaml` | Reproducible parameters and random seed |
| `hardhat/` | Solidity settlement contract, tests, gas benchmark, and connected API-to-contract script |
| `dashboard/` | Local Next.js interface for the live FastAPI protocol runner and saved evidence |
| `outputs/raw/` | Saved Aer calibration probabilities |
| `outputs/processed/` | Saved simulation, performance, contract, end-to-end, and IBM results |
| `outputs/metadata/` | Recorded execution environment |
| `outputs/figures/` | Generated PNG and PDF evaluation figures |
| `EXPERIMENTS.md` | Experimental design and metric definitions |
| `REPRODUCIBILITY.md` | Clean-environment reproduction and validation guide |
| `PAPER_CODE_TRACEABILITY.md` | Mapping between manuscript claims, code, tests, and artifacts |

## Prerequisites

The validated Windows environment used:

- Python 3.12;
- Node.js 22 or later with npm;
- pnpm 11; and
- Git.

The recorded package and machine details are in
`outputs/metadata/environment.json`.

## Install

Open PowerShell in the cloned repository root.

Create the Python environment:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e ".[test]"
```

Install the locked dashboard dependencies:

```powershell
Set-Location dashboard
npm ci
Set-Location ..
```

Install the locked smart-contract dependencies:

```powershell
Set-Location hardhat
pnpm install --frozen-lockfile
Set-Location ..
```

On Linux or macOS, replace `.\.venv\Scripts\python.exe` with
`.venv/bin/python`.

## Run the localhost prototype

The interactive prototype uses two local processes.

### 1. Start the FastAPI protocol service

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m uvicorn qcurrency_experiments.server:app --host 127.0.0.1 --port 8765
```

The health endpoint is available at <http://127.0.0.1:8765/health>.

### 2. Start the dashboard

In a second PowerShell window:

```powershell
Set-Location dashboard
npm run dev
```

Open <http://localhost:3000>.

The dashboard calls the real local `/prepare`, `/present`, `/route`, and
`/verify/local` endpoints. It also displays the saved contract, simulation,
performance, and IBM evidence. It requires no ChatGPT, GitHub, or IBM sign-in.

Stop either local service with `Ctrl+C`.

## Validate the implementation

### Python protocol and API tests

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

### Dashboard build and tests

```powershell
Set-Location dashboard
npm test
Set-Location ..
```

### Solidity build, tests, and gas benchmark

```powershell
Set-Location hardhat
pnpm run build
pnpm test
pnpm benchmark
Set-Location ..
```

## Reproduce the local experiments

The full local simulation uses the fixed parameters and seed in
`configs/experiment.yaml`:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.run_all
```

The command regenerates the local calibration, processed CSV/JSON results,
metadata, and evaluation figures under `outputs/`. Because stochastic
experiments and software environments can differ, compare regenerated artifacts
with the committed results and recorded environment rather than assuming
byte-identical files across platforms.

## Run the connected API-to-contract flow

Keep the FastAPI service running on port `8765`. In another PowerShell window:

```powershell
Set-Location hardhat
pnpm e2e
```

This run prepares and routes a token through the Python service, verifies the
recipient presentation, signs the recipient-bound EIP-712 certificate, redeems
the token on the local Hardhat network, and checks the reserve invariant.

## Optional IBM Quantum experiment

The complete parameter study runs locally with Qiskit Aer. IBM hardware access
is optional and is used only for six shallow circuits.

Install the IBM extra:

```powershell
.\.venv\Scripts\python.exe -m pip install -e ".[test,ibm]"
```

Rehearse without QPU use:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.ibm_rehearsal
```

Save an IBM account through Qiskit's hidden prompt:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.ibm_save_account
```

Inspect the safe account summary, then run only when QPU use is intended:

```powershell
.\.venv\Scripts\python.exe -m qcurrency_experiments.ibm_hardware
.\.venv\Scripts\python.exe -m qcurrency_experiments.ibm_hardware --execute
```

No IBM API key, service credential, blockchain wallet key, or other secret is
stored in this repository. IBM credentials remain in the user's local Qiskit
configuration.

## Protocol and evidence boundaries

- The holder and QPS maintain logically separate views within one FastAPI
  process; the prototype does not demonstrate physical process isolation.
- The QPS receives the token identifier and blind routing bit
  \(c=b\mathbin{\mathrm{xor}}z\), but not the recipient \(b\) or secret \(z\).
- The API rejects a second wallet presentation candidate, a second QPS route,
  recipient information sent to the QPS route endpoint, policy overrides, and
  preparation-transcript tampering.
- Saved zero-dual-event observations are empirical results under the configured
  attack and thresholds, not proofs of zero attack probability.
- The IBM experiment validates shallow primitives only; it is not a complete
  S-token execution, security proof, network deployment, or scalability test.

For the exact assumptions, metrics, commands, and expected artifacts, see
`EXPERIMENTS.md`, `REPRODUCIBILITY.md`, and
`PAPER_CODE_TRACEABILITY.md`.
