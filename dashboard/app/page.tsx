"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type ApiStatus = "checking" | "online" | "offline";

type VerificationResult = {
  recipient: number;
  detected_count: number;
  check_count: number;
  minimum_check_count: number;
  error_count: number;
  error_rate: number;
  detection_pass: boolean;
  check_set_pass: boolean;
  accepted: boolean;
  verification_microseconds: number;
  evidence_hash: string;
};

type LiveRun = {
  tokenId: string;
  preparationCommitment: string;
  routingBit: number;
  routingCommitment: string;
  presentationId: string;
  evidenceHash: string;
  verification: VerificationResult;
};

type EventRow = {
  label: string;
  detail: string;
  state: "complete" | "active" | "waiting" | "rejected";
};

const API_BASE = "http://127.0.0.1:8765";
const DEFAULT_MINIMUM_CHECK_COUNTS: Record<number, number> = {
  128: 33,
  512: 162,
  2048: 707,
  8192: 2951,
};

const verifiedRun = {
  detectedCount: 1874,
  checkCount: 963,
  minimumCheckCount: 707,
  errorCount: 18,
  errorRate: 0.018691588785046728,
  createGas: 294274,
  activateGas: 41146,
  redeemGas: 107243,
  totalReserve: 1000000,
  tokenValue: 100000,
  ibmBackend: "ibm_marrakesh",
  ibmShots: 6144,
  ibmQpuSeconds: 4,
  ibmMatchedCorrectRate: 0.99609375,
  ibmBreidbartCorrectRate: 0.841796875,
};

const workflow = [
  {
    number: "01",
    title: "Reserve locked",
    detail: "Issuer collateral is recorded on the permissioned ledger.",
  },
  {
    number: "02",
    title: "Q-token prepared",
    detail: "BB84 states and a preparation commitment are generated.",
  },
  {
    number: "03",
    title: "One-time route selected",
    detail: "The wallet derives blind bit c; the QPS records c once without learning the recipient.",
  },
  {
    number: "04",
    title: "Local presentation",
    detail: "The stored measurement evidence is presented to the selected recipient.",
  },
  {
    number: "05",
    title: "Evidence verified",
    detail: "The recipient checks detection and error thresholds locally.",
  },
  {
    number: "06",
    title: "Certificate signed",
    detail: "Accepted evidence is bound to an EIP-712 certificate.",
  },
  {
    number: "07",
    title: "Ledger redeemed",
    detail: "The contract transfers the reserved value exactly once.",
  },
];

function shortHash(value?: string) {
  if (!value) return "—";
  if (value.length < 22) return value;
  return `${value.slice(0, 12)}…${value.slice(-8)}`;
}

function percent(value: number, digits = 2) {
  return `${(value * 100).toFixed(digits)}%`;
}

export default function Home() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [running, setRunning] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const [run, setRun] = useState<LiveRun | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("honest");
  const [profile, setProfile] = useState("moderate");
  const [tokenSize, setTokenSize] = useState(2048);
  const [detection, setDetection] = useState(0.9);
  const [recipient, setRecipient] = useState(0);
  const [gammaDetection, setGammaDetection] = useState(0.75);
  const [gammaError, setGammaError] = useState(0.08);
  const [minimumCheckCount, setMinimumCheckCount] = useState(707);

  const checkApi = useCallback(async () => {
    setApiStatus("checking");
    try {
      const response = await fetch(`${API_BASE}/health`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("API did not return a healthy status.");
      setApiStatus("online");
      return true;
    } catch {
      setApiStatus("offline");
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/health`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("API did not return a healthy status.");
        if (!cancelled) setApiStatus("online");
      })
      .catch(() => {
        if (!cancelled) setApiStatus("offline");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const events = useMemo<EventRow[]>(() => {
    if (!run) {
      return workflow.map((item, index) => ({
        label: item.title,
        detail:
          running && activeStep === index
            ? "Executing now"
            : index === 0
              ? "Verified reserve snapshot loaded"
              : "Waiting for a live run",
        state:
          running && activeStep === index
            ? "active"
            : index === 0
              ? "complete"
              : "waiting",
      }));
    }
    const accepted = run.verification.accepted;
    return [
      {
        label: "Reserve locked",
        detail: "1,000,000 units conserved in the verified contract run",
        state: "complete",
      },
      {
        label: "Q-token prepared",
        detail: shortHash(run.preparationCommitment),
        state: "complete",
      },
      {
        label: "One-time route selected",
        detail: shortHash(run.routingCommitment),
        state: "complete",
      },
      {
        label: "Local presentation",
        detail: shortHash(run.presentationId),
        state: "complete",
      },
      {
        label: "Evidence verified",
        detail: accepted
          ? `${percent(run.verification.error_rate)} QBER — accepted`
          : `${percent(run.verification.error_rate)} QBER — rejected`,
        state: accepted ? "complete" : "rejected",
      },
      {
        label: "Certificate signed",
        detail: accepted
          ? "Demonstrated in the saved API-to-Hardhat run"
          : "Not issued for rejected evidence",
        state: accepted ? "complete" : "waiting",
      },
      {
        label: "Ledger redeemed",
        detail: accepted
          ? "Verified Hardhat evidence: state REDEEMED"
          : "No state transition",
        state: accepted ? "complete" : "waiting",
      },
    ];
  }, [run, running, activeStep]);

  async function runProtocol() {
    setRunning(true);
    setRun(null);
    setError("");
    setActiveStep(0);

    try {
      const healthy = apiStatus === "online" || (await checkApi());
      if (!healthy) {
        throw new Error(
          "The local experiment service is offline. Start FastAPI, then check the connection again.",
        );
      }

      setActiveStep(1);
      const prepareResponse = await fetch(`${API_BASE}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token_size: tokenSize,
          detection_probability: detection,
          gamma_detection: gammaDetection,
          gamma_error: gammaError,
          minimum_check_count: minimumCheckCount,
          eligible_recipients: [recipient],
          profile,
          mode,
          seed: 4355592,
        }),
      });
      if (!prepareResponse.ok) {
        throw new Error(`Preparation failed (${prepareResponse.status}).`);
      }
      const prepared = await prepareResponse.json();

      setActiveStep(2);
      const presentResponse = await fetch(`${API_BASE}/present`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token_id: prepared.token_id,
          intended_recipient: recipient,
        }),
      });
      if (!presentResponse.ok) {
        throw new Error(`Presentation failed (${presentResponse.status}).`);
      }
      const presented = await presentResponse.json();

      const routeResponse = await fetch(`${API_BASE}/route`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token_id: prepared.token_id,
          routing_bit: presented.routing_bit,
        }),
      });
      if (!routeResponse.ok) {
        throw new Error(`Blind routing failed (${routeResponse.status}).`);
      }
      const routed = await routeResponse.json();

      setActiveStep(4);
      const verifyResponse = await fetch(`${API_BASE}/verify/local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          presentation_id: presented.presentation_id,
          recipient,
        }),
      });
      if (!verifyResponse.ok) {
        throw new Error(`Verification failed (${verifyResponse.status}).`);
      }
      const verification: VerificationResult = await verifyResponse.json();

      setActiveStep(verification.accepted ? 6 : 4);
      setRun({
        tokenId: prepared.token_id,
        preparationCommitment: prepared.preparation_commitment,
        routingBit: presented.routing_bit,
        routingCommitment: routed.routing_commitment,
        presentationId: presented.presentation_id,
        evidenceHash: presented.evidence_hash,
        verification,
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The live run could not be completed.",
      );
    } finally {
      setRunning(false);
    }
  }

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Q-Currency dashboard home">
          <span className="brand-mark" aria-hidden="true">
            Q
          </span>
          <span>
            <strong>Q-Currency</strong>
            <small>Protocol observatory</small>
          </span>
        </a>
        <nav aria-label="Dashboard sections">
          <a href="#protocol">Protocol</a>
          <a href="#runner">Live runner</a>
          <a href="#evidence">Evidence</a>
        </nav>
        <div className={`api-pill ${apiStatus}`}>
          <span aria-hidden="true" />
          {apiStatus === "online"
            ? "Local API online"
            : apiStatus === "offline"
              ? "Local API offline"
              : "Checking API"}
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="eyebrow">Reserve-backed quantum payment prototype</p>
          <h1>
            One token.
            <br />
            <em>Two layers of proof.</em>
          </h1>
          <p className="hero-lede">
            Q-Currency combines recipient-local quantum evidence for the transfer
            moment with a permissioned ledger for reserve conservation, policy,
            and final redemption.
          </p>
          <div className="hero-actions">
            <a className="primary-button" href="#runner">
              Run the protocol
              <span aria-hidden="true">→</span>
            </a>
            <a className="text-link" href="#evidence">
              Inspect verified evidence
            </a>
          </div>
          <div className="truth-row">
            <span>Aer calibrated</span>
            <span>FastAPI connected</span>
            <span>Hardhat verified</span>
            <span>IBM QPU complete</span>
          </div>
        </div>

        <div className="hero-visual" aria-label="Q-Currency system overview">
          <div className="visual-orbit orbit-one" />
          <div className="visual-orbit orbit-two" />
          <div className="visual-core">
            <span className="core-kicker">Q-token</span>
            <strong>2048</strong>
            <small>prepared quantum states</small>
          </div>
          <div className="orbit-card card-reserve">
            <span>Reserve</span>
            <strong>1,000,000</strong>
            <small>invariant holds</small>
          </div>
          <div className="orbit-card card-local">
            <span>Local check</span>
            <strong>1.87%</strong>
            <small>verified QBER</small>
          </div>
          <div className="orbit-card card-ledger">
            <span>Ledger state</span>
            <strong>REDEEMED</strong>
            <small>one canonical outcome</small>
          </div>
        </div>
      </section>

      <section className="protocol-section" id="protocol">
        <div className="section-heading">
          <div>
            <p className="eyebrow">System lifecycle</p>
            <h2>From locked reserve to final redemption</h2>
          </div>
          <p>
            The quantum layer does not replace blockchain consensus. It adds
            locally verifiable, recipient-specific transfer evidence before the
            ledger records the final outcome.
          </p>
        </div>

        <div className="workflow-grid">
          {workflow.map((item, index) => (
            <article className="workflow-card" key={item.number}>
              <div className="workflow-topline">
                <span>{item.number}</span>
                {index < workflow.length - 1 && <i aria-hidden="true">→</i>}
              </div>
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="runner-section" id="runner">
        <div className="runner-intro">
          <p className="eyebrow">Interactive experiment</p>
          <h2>Run one real QT1 simulation</h2>
          <p>
            The browser sends these parameters to the local FastAPI service. The
            returned token identifiers, measurement evidence, and verification
            values are produced by the experiment code—not by the interface.
          </p>
        </div>

        <div className="runner-grid">
          <form
            className="control-panel"
            onSubmit={(event) => {
              event.preventDefault();
              void runProtocol();
            }}
          >
            <div className="panel-heading">
              <span className="panel-index">A</span>
              <div>
                <h3>Protocol controls</h3>
                <p>Reproducible seed: 4,355,592</p>
              </div>
            </div>

            <div className="field-grid">
              <label>
                Presentation strategy
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="honest">Honest holder</option>
                  <option value="breidbart">Breidbart attack</option>
                  <option value="random">Random evidence</option>
                </select>
              </label>

              <label>
                Aer profile
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                >
                  <option value="ideal">Ideal</option>
                  <option value="moderate">Moderate noise</option>
                  <option value="stressed">Stressed noise</option>
                </select>
              </label>

              <label>
                Token size
                <select
                  value={tokenSize}
                  onChange={(e) => {
                    const size = Number(e.target.value);
                    setTokenSize(size);
                    setMinimumCheckCount(DEFAULT_MINIMUM_CHECK_COUNTS[size]);
                  }}
                >
                  <option value={128}>128 states</option>
                  <option value={512}>512 states</option>
                  <option value={2048}>2,048 states</option>
                  <option value={8192}>8,192 states</option>
                </select>
              </label>

              <label>
                Intended recipient
                <select
                  value={recipient}
                  onChange={(e) => setRecipient(Number(e.target.value))}
                >
                  <option value={0}>Recipient A</option>
                  <option value={1}>Recipient B</option>
                </select>
              </label>
            </div>

            <label className="range-field">
              <span>
                Detection probability
                <strong>{percent(detection, 0)}</strong>
              </span>
              <input
                type="range"
                min="0.25"
                max="1"
                step="0.05"
                value={detection}
                onChange={(e) => setDetection(Number(e.target.value))}
              />
            </label>

            <div className="threshold-grid">
              <label>
                Detection threshold
                <input
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  value={gammaDetection}
                  onChange={(e) => setGammaDetection(Number(e.target.value))}
                />
              </label>
              <label>
                Error threshold
                <input
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  value={gammaError}
                  onChange={(e) => setGammaError(Number(e.target.value))}
                />
              </label>
              <label>
                Minimum check set
                <input
                  type="number"
                  min="1"
                  max={tokenSize}
                  step="1"
                  value={minimumCheckCount}
                  onChange={(e) => setMinimumCheckCount(Number(e.target.value))}
                />
              </label>
            </div>

            <button className="run-button" type="submit" disabled={running}>
              <span>{running ? "Running protocol…" : "Run live protocol"}</span>
              <b aria-hidden="true">{running ? "•••" : "→"}</b>
            </button>

            <button
              className="connection-button"
              type="button"
              onClick={() => void checkApi()}
            >
              Check local API connection
            </button>

            {error && (
              <div className="error-message" role="alert">
                <strong>Live run unavailable</strong>
                <span>{error}</span>
                <code>
                  python -m uvicorn qcurrency_experiments.server:app --port 8765
                </code>
              </div>
            )}
          </form>

          <div className="result-panel" aria-live="polite">
            <div className="panel-heading">
              <span className="panel-index amber">B</span>
              <div>
                <h3>Execution trace</h3>
                <p>
                  {run
                    ? "Live result from the local API"
                    : "Awaiting a live protocol run"}
                </p>
              </div>
            </div>

            <div className="event-list">
              {events.map((event, index) => (
                <div className={`event-row ${event.state}`} key={event.label}>
                  <div className="event-rail">
                    <span>
                      {event.state === "complete"
                        ? "✓"
                        : event.state === "rejected"
                          ? "×"
                          : index + 1}
                    </span>
                    {index < events.length - 1 && <i />}
                  </div>
                  <div>
                    <h4>{event.label}</h4>
                    <p>{event.detail}</p>
                  </div>
                </div>
              ))}
            </div>

            {run && (
              <div
                className={`decision-card ${
                  run.verification.accepted ? "accepted" : "rejected"
                }`}
              >
                <div>
                  <span>Local decision</span>
                  <strong>
                    {run.verification.accepted ? "ACCEPTED" : "REJECTED"}
                  </strong>
                </div>
                <dl>
                  <div>
                    <dt>Detected</dt>
                    <dd>{run.verification.detected_count.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>Checked</dt>
                    <dd>
                      {run.verification.check_count.toLocaleString()} /{" "}
                      {run.verification.minimum_check_count.toLocaleString()} min
                    </dd>
                  </div>
                  <div>
                    <dt>Errors</dt>
                    <dd>{run.verification.error_count.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>QBER</dt>
                    <dd>{percent(run.verification.error_rate)}</dd>
                  </div>
                </dl>
                <div className="hash-list">
                  <span>
                    Token ID <code>{shortHash(run.tokenId)}</code>
                  </span>
                  <span>
                    Evidence <code>{shortHash(run.evidenceHash)}</code>
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="reserve-section">
        <div className="reserve-copy">
          <p className="eyebrow">Canonical settlement</p>
          <h2>The contract keeps the money story exact.</h2>
          <p>
            The Q-token supplies transfer evidence. The Solidity contract still
            controls eligibility, reserve encumbrance, replay protection, error
            policy, redemption, release, and revocation.
          </p>
          <div className="contract-tags">
            <span>AccessControl</span>
            <span>EIP-712</span>
            <span>Nonce replay guard</span>
            <span>Reserve invariant</span>
          </div>
        </div>
        <div className="reserve-ledger">
          <div className="ledger-header">
            <span>Verified end-to-end snapshot</span>
            <b>Invariant holds</b>
          </div>
          <div className="reserve-total">
            <span>Total reserve</span>
            <strong>{verifiedRun.totalReserve.toLocaleString()}</strong>
            <small>accounted reserve = total reserve</small>
          </div>
          <div className="balance-flow">
            <div>
              <span>Issuer available</span>
              <strong>900,000</strong>
            </div>
            <i aria-hidden="true">→</i>
            <div className="recipient-balance">
              <span>Recipient available</span>
              <strong>100,000</strong>
            </div>
          </div>
          <p>
            The verified 100,000-unit token moved from the issuer&apos;s reserve
            allocation to the eligible recipient. Total accounted value remained
            1,000,000 units.
          </p>
        </div>
      </section>

      <section className="evidence-section" id="evidence">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Evaluation evidence</p>
            <h2>What has actually been executed</h2>
          </div>
          <p>
            Every value below comes from the saved experiment outputs. The IBM
            result is reported as a limited primitive-level hardware spot-check,
            not as an end-to-end S-token or security experiment.
          </p>
        </div>

        <div className="metric-grid">
          <article>
            <span>Honest acceptance</span>
            <strong>4,000 / 4,000</strong>
            <p>N = 2,048, moderate noise, 8% threshold</p>
          </article>
          <article>
            <span>Dual attack acceptance</span>
            <strong>0 / 4,000</strong>
            <p>Breidbart strategy at N = 2,048</p>
          </article>
          <article>
            <span>Local verification</span>
            <strong>0.109 ms</strong>
            <p>Median direct decision time at N = 2,048</p>
          </article>
          <article>
            <span>API verification</span>
            <strong>4.04 ms</strong>
            <p>Median local endpoint latency, 500 calls</p>
          </article>
          <article>
            <span>IBM hardware</span>
            <strong>6,144 shots</strong>
            <p>{verifiedRun.ibmBackend}; {verifiedRun.ibmQpuSeconds} QPU charge seconds</p>
          </article>
        </div>

        <div className="chart-grid">
          <figure>
            <div className="figure-label">
              <span>Protocol robustness</span>
              <b>Simulation output</b>
            </div>
            <img
              src="/protocol_evaluation.png"
              alt="Protocol evaluation plots showing honest acceptance, attack rejection, and noise and loss behavior"
            />
            <figcaption>
              Honest correctness, conflicting-presentation resistance, and
              sensitivity to noise and loss.
            </figcaption>
          </figure>
          <figure>
            <div className="figure-label">
              <span>System performance</span>
              <b>Measured locally</b>
            </div>
            <img
              src="/system_performance.png"
              alt="System performance plots showing verification throughput and local versus online latency"
            />
            <figcaption>
              Direct verification throughput, controlled network-delay
              comparison, and contract gas counts.
            </figcaption>
          </figure>
        </div>

        <div className="evidence-table-wrap">
          <table>
            <caption>End-to-end proof chain</caption>
            <thead>
              <tr>
                <th>Layer</th>
                <th>Executed artifact</th>
                <th>Verified outcome</th>
                <th>Scope</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Quantum simulation</td>
                <td>Qiskit Aer + QT1 implementation</td>
                <td>
                  {verifiedRun.detectedCount} detected; {verifiedRun.errorCount}{" "}
                  errors; {verifiedRun.checkCount}/{verifiedRun.minimumCheckCount}{" "}
                  checked/minimum; {percent(verifiedRun.errorRate)} QBER
                </td>
                <td>Local stochastic simulation</td>
              </tr>
              <tr>
                <td>Service</td>
                <td>FastAPI prepare / present / verify</td>
                <td>Accepted recipient-local evidence</td>
                <td>Live through this dashboard</td>
              </tr>
              <tr>
                <td>Settlement</td>
                <td>QCurrencySettlement.sol</td>
                <td>
                  REDEEMED; reserve invariant holds; {verifiedRun.redeemGas.toLocaleString()}{" "}
                  gas
                </td>
                <td>Hardhat local chain</td>
              </tr>
              <tr>
                <td>Quantum hardware</td>
                <td>Six depth-two circuits on {verifiedRun.ibmBackend}</td>
                <td>
                  {percent(verifiedRun.ibmMatchedCorrectRate, 3)} matched-basis
                  correctness; {percent(verifiedRun.ibmBreidbartCorrectRate, 3)}{" "}
                  Breidbart correctness
                </td>
                <td>
                  {verifiedRun.ibmShots.toLocaleString()} shots;{" "}
                  {verifiedRun.ibmQpuSeconds} QPU charge seconds
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="boundary-section">
        <div>
          <span className="boundary-number">01</span>
          <h3>Live in the dashboard</h3>
          <p>
            QT1 token preparation, honest or adversarial presentation, and local
            verification through the running FastAPI service.
          </p>
        </div>
        <div>
          <span className="boundary-number">02</span>
          <h3>Loaded as verified evidence</h3>
          <p>
            Contract gas, reserve conservation, replay protection, and the saved
            API-to-Hardhat redemption result.
          </p>
        </div>
        <div>
          <span className="boundary-number pending">03</span>
          <h3>Still future evidence</h3>
          <p>
            Physical network deployment, separated-recipient operation,
            production scale, and a complete hardware S-token remain future
            evidence.
          </p>
        </div>
      </section>

      <footer>
        <div className="brand footer-brand">
          <span className="brand-mark" aria-hidden="true">
            Q
          </span>
          <span>
            <strong>Q-Currency</strong>
            <small>Research prototype dashboard</small>
          </span>
        </div>
        <p>
          Practical quantum transfer evidence + permissioned reserve settlement.
        </p>
        <a href="#top">Back to top ↑</a>
      </footer>
    </main>
  );
}
