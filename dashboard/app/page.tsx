"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type ApiStatus = "checking" | "online" | "offline";

type VerificationResult = {
  recipient: number;
  recipient_count: number;
  route_width: number;
  token_size: number;
  total_quantum_states: number;
  detected_count: number;
  check_count: number;
  minimum_check_count: number;
  error_count: number;
  error_rate: number;
  minimum_block_detected_count: number;
  minimum_block_check_count: number;
  maximum_block_error_rate: number;
  maximum_block_error_ppm: number;
  block_error_rates: number[];
  detection_pass: boolean;
  check_set_pass: boolean;
  accepted: boolean;
  verification_microseconds: number;
  evidence_hash: string;
};

type PreparedRun = {
  token_id: string;
  preparation_commitment: string;
  token_size: number;
  recipient_count: number;
  route_width: number;
  total_quantum_states: number;
  gamma_detection: number;
  gamma_error: number;
  minimum_check_count: number;
  eligible_recipients: number[];
};

type SettlementResult = {
  execution_environment: string;
  chain_id: string;
  contract_address: string;
  selected_recipient: number;
  selected_recipient_address: string;
  recipient_count: number;
  rejected_alternative_labels: number[];
  all_alternatives_rejected: boolean;
  final_state: number;
  final_state_name: string;
  total_reserve: string;
  accounted_reserve: string;
  reserve_invariant_holds: boolean;
  selected_recipient_balance: string;
  token_value: string;
  transaction_hashes: Record<string, string>;
  gas: Record<string, string>;
};

type PreparedSettlement = {
  session_id: string;
  execution_environment: string;
  chain_id: string;
  contract_address: string;
  state: number;
  state_name: string;
  recipient_count: number;
  route_width: number;
  token_size_per_block: number;
  total_quantum_states: number;
  reserve_locked: string;
  total_reserve: string;
  transaction_hashes: Record<string, string>;
  gas: Record<string, string>;
};

type LiveRun = {
  tokenId: string;
  preparationCommitment: string;
  routingVector: number;
  routingCommitment: string;
  presentationId: string;
  evidenceHash: string;
  verification: VerificationResult;
  settlement: SettlementResult | null;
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
  recipientCount: 5,
  routeWidth: 3,
  totalStates: 6144,
  selectedRecipientLabel: 3,
  rejectedAlternativeCount: 4,
  detectedCount: 5576,
  minimumBlockDetectedCount: 1846,
  checkCount: 2797,
  minimumCheckCount: 707,
  minimumBlockCheckCount: 889,
  errorCount: 51,
  errorRate: 0.018233821952091527,
  maximumBlockErrorRate: 0.024261603375527425,
  createGas: 546654,
  activateGas: 41212,
  redeemGas: 113489,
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
    detail: "M independent BB84 blocks and one preparation commitment are generated.",
  },
  {
    number: "03",
    title: "One-time route selected",
    detail: "After preparation, the wallet derives one blind routing byte; the QPS records it once.",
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
  const [preparedRun, setPreparedRun] = useState<PreparedRun | null>(null);
  const [preparedSettlement, setPreparedSettlement] =
    useState<PreparedSettlement | null>(null);
  const [run, setRun] = useState<LiveRun | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("honest");
  const [profile, setProfile] = useState("moderate");
  const [tokenSize, setTokenSize] = useState(2048);
  const [detection, setDetection] = useState(0.9);
  const [recipientCount, setRecipientCount] = useState(2);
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
            : preparedRun && index === 0
              ? `${Number(preparedSettlement?.reserve_locked ?? 0).toLocaleString()} units encumbered on local Hardhat`
              : preparedRun && index === 1
                ? `${preparedRun.recipient_count} recipients; M=${preparedRun.route_width}; ${preparedRun.total_quantum_states.toLocaleString()} total states`
                : preparedRun && index === 2
                  ? "Choose one recipient now; preparation is already fixed"
                  : "Waiting for a live run",
        state:
          running && activeStep === index
            ? "active"
            : preparedRun && index <= 1
              ? "complete"
              : "waiting",
      }));
    }
    const accepted = run.verification.accepted;
    return [
      {
        label: "Reserve locked",
        detail: run.settlement
          ? `${Number(run.settlement.token_value).toLocaleString()} units settled; reserve invariant holds`
          : "Reserve remains encumbered because local evidence was rejected",
        state: "complete",
      },
      {
        label: "Q-token prepared",
        detail: `${run.verification.recipient_count} recipients; M=${run.verification.route_width}; ${run.verification.total_quantum_states.toLocaleString()} states`,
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
        detail: run.settlement
          ? `Recipient label ${run.verification.recipient} signed the live EIP-712 certificate`
          : "Not issued for rejected evidence",
        state: run.settlement ? "complete" : "waiting",
      },
      {
        label: "Ledger redeemed",
        detail: run.settlement
          ? `${run.settlement.final_state_name}; ${run.settlement.rejected_alternative_labels.length} alternative recipient claim(s) rejected`
          : "No state transition",
        state: run.settlement ? "complete" : "waiting",
      },
    ];
  }, [run, running, activeStep, preparedRun, preparedSettlement]);

  async function prepareToken() {
    setRunning(true);
    setPreparedRun(null);
    setPreparedSettlement(null);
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
          eligible_recipients: Array.from(
            { length: recipientCount },
            (_, label) => label,
          ),
          profile,
          mode,
          seed: 4355592,
        }),
      });
      if (!prepareResponse.ok) {
        throw new Error(`Preparation failed (${prepareResponse.status}).`);
      }
      const prepared: PreparedRun = await prepareResponse.json();

      setActiveStep(0);
      const settlementResponse = await fetch("/api/settlement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prepare",
          prepared,
        }),
      });
      if (!settlementResponse.ok) {
        const body = await settlementResponse.json().catch(() => ({}));
        throw new Error(
          body.error ?? `Hardhat token creation failed (${settlementResponse.status}).`,
        );
      }
      const settlement: PreparedSettlement = await settlementResponse.json();
      setPreparedRun(prepared);
      setPreparedSettlement(settlement);
      setRecipient(0);
      setActiveStep(2);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The Q-token could not be prepared.",
      );
    } finally {
      setRunning(false);
    }
  }

  async function completeProtocol() {
    if (!preparedRun || !preparedSettlement) return;
    setRunning(true);
    setRun(null);
    setError("");
    try {
      setActiveStep(2);
      const presentResponse = await fetch(`${API_BASE}/present`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token_id: preparedRun.token_id,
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
          token_id: preparedRun.token_id,
          routing_vector: presented.routing_vector,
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

      let settlement: SettlementResult | null = null;
      if (verification.accepted) {
        setActiveStep(5);
        const settlementResponse = await fetch("/api/settlement", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "redeem",
            session_id: preparedSettlement.session_id,
            selected_recipient: recipient,
            verification,
          }),
        });
        if (!settlementResponse.ok) {
          const body = await settlementResponse.json().catch(() => ({}));
          throw new Error(
            body.error ?? `Canonical settlement failed (${settlementResponse.status}).`,
          );
        }
        settlement = await settlementResponse.json();
      }
      setActiveStep(verification.accepted ? 6 : 4);
      setRun({
        tokenId: preparedRun.token_id,
        preparationCommitment: preparedRun.preparation_commitment,
        routingVector: presented.routing_vector,
        routingCommitment: routed.routing_commitment,
        presentationId: presented.presentation_id,
        evidenceHash: verification.evidence_hash,
        verification,
        settlement,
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

  function resetProtocol() {
    setPreparedRun(null);
    setPreparedSettlement(null);
    setRun(null);
    setError("");
    setActiveStep(0);
    setRecipient(0);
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
            The browser connects the local FastAPI quantum workflow to a live
            Solidity deployment on the local Hardhat node. Token identifiers,
            evidence, signatures, transactions, and rejection results come from
            the executable prototype rather than from interface fixtures.
          </p>
        </div>

        <div className="runner-grid">
          <form
            className="control-panel"
            onSubmit={(event) => {
              event.preventDefault();
              if (preparedRun) {
                void completeProtocol();
              } else {
                void prepareToken();
              }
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
                How many possible recipients?
                <input
                  type="number"
                  min="2"
                  max="256"
                  step="1"
                  value={recipientCount}
                  disabled={Boolean(preparedRun) || running}
                  onChange={(e) => {
                    const count = Math.max(
                      2,
                      Math.min(256, Number(e.target.value)),
                    );
                    setRecipientCount(count);
                    setRecipient(0);
                  }}
                />
              </label>

              <label>
                Presentation strategy
                <select
                  value={mode}
                  disabled={Boolean(preparedRun) || running}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="honest">Honest holder</option>
                  <option value="breidbart">Breidbart attack</option>
                  <option value="random">Random evidence</option>
                </select>
              </label>

              <label>
                Aer profile
                <select
                  value={profile}
                  disabled={Boolean(preparedRun) || running}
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
                  disabled={Boolean(preparedRun) || running}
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
                Recipient selected after preparation
                <select
                  value={recipient}
                  disabled={!preparedRun || running || Boolean(run)}
                  onChange={(e) => setRecipient(Number(e.target.value))}
                >
                  {Array.from(
                    { length: preparedRun?.recipient_count ?? recipientCount },
                    (_, label) => (
                      <option value={label} key={label}>
                        Recipient {label} (label 0x
                        {label.toString(16).padStart(2, "0")})
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>

            <p>
              {preparedRun
                ? `Preparation is fixed for J=${preparedRun.recipient_count}, M=${preparedRun.route_width}, and ${preparedRun.total_quantum_states.toLocaleString()} total quantum states. Select exactly one recipient now.`
                : `The default is J=2. The protocol uses M=ceil(log2 J) independent blocks, so this choice determines the total M × N states before preparation.`}
            </p>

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
                disabled={Boolean(preparedRun) || running}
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
                  disabled={Boolean(preparedRun) || running}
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
                  disabled={Boolean(preparedRun) || running}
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
                  disabled={Boolean(preparedRun) || running}
                  onChange={(e) => setMinimumCheckCount(Number(e.target.value))}
                />
              </label>
            </div>

            <button
              className="run-button"
              type="submit"
              disabled={running || Boolean(run)}
            >
              <span>
                {running
                  ? "Executing live protocol…"
                  : preparedRun
                    ? "Route, verify, and settle"
                    : "Prepare and lock Q-token"}
              </span>
              <b aria-hidden="true">{running ? "•••" : "→"}</b>
            </button>

            {(preparedRun || run) && (
              <button
                className="connection-button"
                type="button"
                disabled={running}
                onClick={resetProtocol}
              >
                Start a new token
              </button>
            )}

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
                  Start FastAPI on port 8765 and Hardhat on port 8545.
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
                    ? "Live FastAPI and Hardhat result"
                    : preparedRun
                      ? "Q-token READY; select a recipient"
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
                    <dd>
                      {percent(run.verification.maximum_block_error_rate)} worst
                      block
                    </dd>
                  </div>
                  <div>
                    <dt>Recipient policy</dt>
                    <dd>
                      J={run.verification.recipient_count}; M=
                      {run.verification.route_width}
                    </dd>
                  </div>
                  <div>
                    <dt>Quantum states</dt>
                    <dd>
                      {run.verification.total_quantum_states.toLocaleString()} (
                      {run.verification.token_size.toLocaleString()} per block)
                    </dd>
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
                {run.settlement && (
                  <div className="hash-list">
                    <span>
                      Contract{" "}
                      <code>{shortHash(run.settlement.contract_address)}</code>
                    </span>
                    <span>
                      Redemption{" "}
                      <code>
                        {shortHash(run.settlement.transaction_hashes.redeem)}
                      </code>
                    </span>
                    <span>
                      Alternatives rejected{" "}
                      <code>
                        {run.settlement.rejected_alternative_labels.length}/
                        {run.settlement.recipient_count - 1}
                      </code>
                    </span>
                  </div>
                )}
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
            <span>
              {run?.settlement
                ? "Live canonical settlement"
                : preparedSettlement
                  ? "Live reserve encumbrance"
                  : "Awaiting local Hardhat execution"}
            </span>
            <b>
              {run?.settlement
                ? "Invariant holds"
                : preparedSettlement
                  ? "Token READY"
                  : "No fixture data"}
            </b>
          </div>
          <div className="reserve-total">
            <span>Total reserve</span>
            <strong>
              {Number(
                run?.settlement?.total_reserve ??
                  preparedSettlement?.total_reserve ??
                  0,
              ).toLocaleString()}
            </strong>
            <small>
              {run?.settlement
                ? `accounted reserve = ${Number(run.settlement.accounted_reserve).toLocaleString()}`
                : "generated when the local token is prepared"}
            </small>
          </div>
          <div className="balance-flow">
            <div>
              <span>{run?.settlement ? "Issuer available" : "Encumbered"}</span>
              <strong>
                {run?.settlement
                  ? (
                      Number(run.settlement.total_reserve) -
                      Number(run.settlement.token_value)
                    ).toLocaleString()
                  : Number(
                      preparedSettlement?.reserve_locked ?? 0,
                    ).toLocaleString()}
              </strong>
            </div>
            <i aria-hidden="true">→</i>
            <div className="recipient-balance">
              <span>Recipient available</span>
              <strong>
                {Number(
                  run?.settlement?.selected_recipient_balance ?? 0,
                ).toLocaleString()}
              </strong>
            </div>
          </div>
          <p>
            {run?.settlement
              ? `The selected label ${run.settlement.selected_recipient} received the ${Number(run.settlement.token_value).toLocaleString()}-unit token. All ${run.settlement.rejected_alternative_labels.length} alternative label claims were rejected after the canonical redemption.`
              : preparedSettlement
                ? `The local contract is ${preparedSettlement.state_name}. Its ordered policy contains ${preparedSettlement.recipient_count} possible recipients; selection remains open until Stage II.`
                : "Prepare a token to deploy the contract, deposit reserve, bind the ordered recipient policy, and activate the Q-token."}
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
            <p>Every tested J at N = 2,048, moderate noise</p>
          </article>
          <article>
            <span>Conflicting acceptance</span>
            <strong>0 / 4,000</strong>
            <p>Every tested J at N = 2,048, Breidbart strategy</p>
          </article>
          <article>
            <span>Local verification</span>
            <strong>0.221 ms</strong>
            <p>Median direct J = 2 decision at N = 2,048</p>
          </article>
          <article>
            <span>API verification</span>
            <strong>4.105 ms</strong>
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
          <figure>
            <div className="figure-label">
              <span>Recipient-set security</span>
              <b>J = 2, 3, 5, 7</b>
            </div>
            <img
              src="/multi_recipient_security.png"
              alt="Honest and adversarial acceptance results across two, three, five, and seven possible recipients"
            />
            <figcaption>
              Honest acceptance and conflicting-presentation observations across
              the tested recipient counts and per-block state counts.
            </figcaption>
          </figure>
          <figure>
            <div className="figure-label">
              <span>Recipient-set resources</span>
              <b>M = ceiling(log2 J)</b>
            </div>
            <img
              src="/multi_recipient_scaling.png"
              alt="Prepared state count, transcript storage, and timing across recipient counts and per-block state counts"
            />
            <figcaption>
              Prepared states, transcript bytes, preparation time, and local
              verification time for the composed protocol.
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
                  J = {verifiedRun.recipientCount}, M = {verifiedRun.routeWidth},{" "}
                  {verifiedRun.totalStates.toLocaleString()} states;{" "}
                  {verifiedRun.detectedCount.toLocaleString()} detected;{" "}
                  {verifiedRun.errorCount} errors; aggregate{" "}
                  {percent(verifiedRun.errorRate)} QBER; worst block{" "}
                  {percent(verifiedRun.maximumBlockErrorRate)} QBER
                </td>
                <td>Local stochastic simulation</td>
              </tr>
              <tr>
                <td>Service</td>
                <td>FastAPI prepare / present / route / verify</td>
                <td>
                  Deferred choice of label {verifiedRun.selectedRecipientLabel};
                  all-block local decision; minimum block counts{" "}
                  {verifiedRun.minimumBlockDetectedCount.toLocaleString()} detected
                  and {verifiedRun.minimumBlockCheckCount.toLocaleString()} checked
                  against {verifiedRun.minimumCheckCount}
                </td>
                <td>Live through this dashboard</td>
              </tr>
              <tr>
                <td>Settlement</td>
                <td>QCurrencySettlement.sol</td>
                <td>
                  REDEEMED; reserve invariant holds; {verifiedRun.redeemGas.toLocaleString()}{" "}
                  gas in the saved five-recipient end-to-end run; all{" "}
                  {verifiedRun.rejectedAlternativeCount} alternative labels rejected
                </td>
                <td>Live local Hardhat chain</td>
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
            Multi-recipient QT1 preparation, deferred selection, blind routing,
            local verification, certificate signing, canonical redemption, and
            competing-label rejection through FastAPI and Hardhat.
          </p>
        </div>
        <div>
          <span className="boundary-number">02</span>
          <h3>Reproducible saved evidence</h3>
          <p>
            Parameter sweeps, performance distributions, contract gas,
            security tests, and the limited IBM primitive run are loaded from
            generated repository artifacts.
          </p>
        </div>
        <div>
          <span className="boundary-number pending">03</span>
          <h3>Still future evidence</h3>
          <p>
            Physical network deployment, separated-recipient operation,
            Besu deployment, production scale, and a complete hardware S-token
            remain future evidence.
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
