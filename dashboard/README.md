# Q-Currency Protocol Observatory

This localhost-only dashboard drives the real FastAPI preparation, presentation,
blind-routing, and recipient-local verification endpoints. It also displays the
saved simulation, smart-contract, end-to-end, and limited IBM Quantum evidence
reported by the research prototype.

## Run locally

Install the dashboard dependencies once:

```powershell
npm ci
```

Start the FastAPI service from the repository root:

```powershell
.\.venv\Scripts\python.exe -m uvicorn qcurrency_experiments.server:app --host 127.0.0.1 --port 8765
```

In another PowerShell window, start the dashboard from this directory:

```powershell
npm run dev
```

Open <http://localhost:3000>. The dashboard is intentionally configured for
localhost and does not require a ChatGPT, GitHub, or IBM Quantum sign-in.

## Validate

```powershell
npm test
```

The test command performs a production Next.js build and checks the protocol
endpoints, research assets, metadata, and absence of hosting-specific
scaffolding.
