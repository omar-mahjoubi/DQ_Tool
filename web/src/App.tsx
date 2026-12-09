import { useState, type FormEvent, type ReactNode } from "react";

type DatabaseType = "mysql" | "oracle" | "sqlserver";
type CheckType = "completeness" | "validity";
type ValidityType = "allowed_values" | "range" | "pattern";

interface ConnectionInput {
  db_type: DatabaseType;
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string | null;
  service_name?: string;
  odbc_driver?: string;
}

interface CheckResult {
  status: "PASS" | "FAIL";
  dimension: string;
  check_name: string;
  table: string;
  column: string;
  total_rows: number;
  valid_rows: number;
  failed_rows: number;
  pass_rate: number;
  threshold: number;
  details: string;
}

const defaultPorts: Record<DatabaseType, string> = {
  mysql: "3306",
  oracle: "1521",
  sqlserver: "1433",
};

function Icon({ name }: { name: "mark" | "arrow" | "table" | "lock" }) {
  if (name === "mark") {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19V5m0 14h16M8 15l3-4 3 2 5-7" /><path d="M16 6h3v3" /></svg>;
  }
  if (name === "arrow") {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14m-7-7 7 7-7 7" /></svg>;
  }
  if (name === "lock") {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" /></svg>;
  }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5h16v14H4zM8 9h8M8 13h5" /><path d="m16 16 2 2 4-4" /></svg>;
}

function App() {
  const [checkType, setCheckType] = useState<CheckType>("completeness");
  const [dbType, setDbType] = useState<DatabaseType>("mysql");
  const [port, setPort] = useState(defaultPorts.mysql);
  const [threshold, setThreshold] = useState("100");
  const [blankStrings, setBlankStrings] = useState(false);
  const [validityType, setValidityType] = useState<ValidityType>("allowed_values");
  const [allowedValues, setAllowedValues] = useState("");
  const [minValue, setMinValue] = useState("");
  const [maxValue, setMaxValue] = useState("");
  const [pattern, setPattern] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const isOracle = dbType === "oracle";
  const isSqlServer = dbType === "sqlserver";

  function handleDatabaseChange(value: DatabaseType) {
    setDbType(value);
    setPort(defaultPorts[value]);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const passwordField = form.elements.namedItem("password") as HTMLInputElement;
    const connection: ConnectionInput = {
      db_type: dbType,
      host: String(data.get("host")).trim(),
      port: Number(port),
      user: String(data.get("user")).trim(),
      password: passwordField.value,
    };
    if (isOracle) connection.service_name = String(data.get("service_name")).trim();
    else connection.database = String(data.get("database")).trim() || null;
    if (isSqlServer) connection.odbc_driver = String(data.get("odbc_driver")).trim();

    const shared = {
      connection,
      schema: String(data.get("schema")).trim() || null,
      table: String(data.get("table")).trim(),
      column: String(data.get("column")).trim(),
      threshold: Number(threshold),
    };

    let endpoint = "/checks/completeness";
    let payload: Record<string, unknown>;
    if (checkType === "completeness") {
      payload = { ...shared, check_blank_strings: blankStrings };
    } else {
      endpoint = "/checks/validity";
      payload = { ...shared, rule_type: validityType };
      if (validityType === "allowed_values") {
        payload.allowed_values = allowedValues.split(/\r?\n|,/).map((value) => value.trim()).filter(Boolean);
      } else if (validityType === "range") {
        if (minValue.trim()) payload.min_value = coerceRuleValue(minValue.trim());
        if (maxValue.trim()) payload.max_value = coerceRuleValue(maxValue.trim());
      } else {
        payload.pattern = pattern.trim();
      }
    }

    setLoading(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(explainApiError(body, response.status));
      setResult(body as CheckResult);
    } catch (caught) {
      setError(caught instanceof TypeError
        ? "Could not reach the API. Check that the FastAPI server is running and try again."
        : caught instanceof Error ? caught.message : "The check failed. Review your inputs and try again.");
    } finally {
      setLoading(false);
      passwordField.value = "";
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="shell brand">
          <div className="brand-mark" aria-hidden="true"><Icon name="mark" /></div>
          <div>DQ Tool<span>Data quality workspace</span></div>
        </div>
      </header>

      <main className="shell main-content">
        <section className="intro">
          <p className="eyebrow">Database quality checks</p>
          <h1>Make data quality<br />visible.</h1>
          <p>Run a focused check against your data. Results are calculated in the database and returned as a clear, row-level summary.</p>
        </section>

        <div className="workspace-grid">
          <section className="card setup-card" aria-labelledby="setup-title">
            <div className="card-heading">
              <div><p className="eyebrow">Configuration</p><h2 id="setup-title">Build a check</h2></div>
              <span className="step-count">01 / 02</span>
            </div>

            <form onSubmit={handleSubmit}>
              <fieldset>
                <legend><span>1</span> Database connection</legend>
                <div className="field-grid">
                  <Field label="Database type">
                    <select name="db-type" value={dbType} onChange={(event) => handleDatabaseChange(event.target.value as DatabaseType)}>
                      <option value="mysql">MySQL</option><option value="oracle">Oracle</option><option value="sqlserver">SQL Server</option>
                    </select>
                  </Field>
                  <Field label="Host"><input name="host" required placeholder="127.0.0.1" autoComplete="off" /></Field>
                  <Field label="Port"><input name="port" type="number" min="1" max="65535" required value={port} onChange={(event) => setPort(event.target.value)} /></Field>
                  {isOracle ? (
                    <Field label="Oracle service name"><input name="service_name" required placeholder="ORCLPDB1" autoComplete="off" /></Field>
                  ) : (
                    <Field label="Database" optional><input name="database" placeholder="analytics" autoComplete="off" /></Field>
                  )}
                  <Field label="Username"><input name="user" required placeholder="Database user" autoComplete="username" /></Field>
                  <Field label="Password"><input name="password" type="password" required placeholder="Enter password" autoComplete="current-password" /></Field>
                  {isSqlServer && <Field label="SQL Server ODBC driver" wide><input name="odbc_driver" defaultValue="ODBC Driver 18 for SQL Server" /></Field>}
                </div>
              </fieldset>

              <fieldset>
                <legend><span>2</span> Check definition</legend>
                <div className="mode-switch" role="group" aria-label="Check dimension">
                  <button className={checkType === "completeness" ? "mode active" : "mode"} type="button" onClick={() => setCheckType("completeness")}>Completeness</button>
                  <button className={checkType === "validity" ? "mode active" : "mode"} type="button" onClick={() => setCheckType("validity")}>Validity</button>
                </div>
                <div className="field-grid data-fields">
                  <Field label="Schema" optional><input name="schema" placeholder="e.g. public" autoComplete="off" /></Field>
                  <Field label="Table"><input name="table" required placeholder="e.g. customers" autoComplete="off" /></Field>
                  <Field label="Column" wide><input name="column" required placeholder="e.g. email" autoComplete="off" /></Field>

                  {checkType === "completeness" ? (
                    <>
                      <Field label="Minimum pass rate (%)"><input type="number" min="0" max="100" step="0.1" required value={threshold} onChange={(event) => setThreshold(event.target.value)} /></Field>
                      <div className="field check-option">
                        <label className="toggle-label"><input type="checkbox" checked={blankStrings} onChange={(event) => setBlankStrings(event.target.checked)} /><span>Treat blank strings as missing</span></label>
                        <small>Also counts empty and whitespace-only text.</small>
                      </div>
                    </>
                  ) : (
                    <>
                      <Field label="Validity rule">
                        <select value={validityType} onChange={(event) => setValidityType(event.target.value as ValidityType)}>
                          <option value="allowed_values">Allowed values</option><option value="range">Value range</option><option value="pattern">SQL LIKE pattern</option>
                        </select>
                      </Field>
                      <Field label="Minimum pass rate (%)"><input type="number" min="0" max="100" step="0.1" required value={threshold} onChange={(event) => setThreshold(event.target.value)} /></Field>
                      {validityType === "allowed_values" && (
                        <Field label="Allowed values" wide><textarea required value={allowedValues} onChange={(event) => setAllowedValues(event.target.value)} placeholder={"G\nPG\nPG-13\nR"} rows={4} /><small>Enter one value per line or separate values with commas.</small></Field>
                      )}
                      {validityType === "range" && (
                        <>
                          <Field label="Minimum value" optional><input value={minValue} onChange={(event) => setMinValue(event.target.value)} placeholder="e.g. 0" /></Field>
                          <Field label="Maximum value" optional><input value={maxValue} onChange={(event) => setMaxValue(event.target.value)} placeholder="e.g. 100" /></Field>
                          <p className="field-note wide">Provide at least one bound. Both ends of the range are inclusive.</p>
                        </>
                      )}
                      {validityType === "pattern" && (
                        <Field label="LIKE pattern" wide><input required value={pattern} onChange={(event) => setPattern(event.target.value)} placeholder="e.g. %@%.%" /><small>Uses SQL wildcards: % matches any sequence, _ matches one character.</small></Field>
                      )}
                    </>
                  )}
                </div>
              </fieldset>

              <div className="form-actions">
                <button className="run-button" type="submit" disabled={loading}>
                  {loading ? "Running check…" : "Run check"}<Icon name="arrow" />
                </button>
                <span>Results are calculated in your database.</span>
              </div>
            </form>
          </section>

          <aside className="result-column">
            <section className="card result-card" aria-live="polite" aria-labelledby="result-heading">
              <div className="card-heading result-heading"><div><p className="eyebrow">Latest run</p><h2 id="result-heading">Check result</h2></div></div>
              <div className="result-content">
                {loading ? <EmptyState title="Running your check" message="Connecting and querying the selected column…" loading />
                  : error ? <div className="error-message" role="alert"><strong>Check could not run</strong><p>{error}</p></div>
                    : result ? <ResultView result={result} />
                      : <EmptyState title="Ready when you are" message="Configure a connection and check to see the result here." />}
              </div>
            </section>
            <p className="privacy-note"><Icon name="lock" />Your password is sent to the API for this request, never saved by this page, and cleared from the form after the run.</p>
          </aside>
        </div>
      </main>

      <footer><div className="shell"><span>DQ Tool <i>·</i> Data quality workspace</span><a href="/docs">API documentation</a></div></footer>
    </>
  );
}

function Field({ label, optional = false, wide = false, children }: { label: string; optional?: boolean; wide?: boolean; children: ReactNode }) {
  return <div className={`field${wide ? " wide" : ""}`}><label>{label}{optional && <span className="optional"> · optional</span>}{children}</label></div>;
}

function EmptyState({ title, message, loading = false }: { title: string; message: string; loading?: boolean }) {
  return <div className="empty-state"><div className={loading ? "empty-icon pulse" : "empty-icon"}><Icon name="table" /></div><strong>{title}</strong><p>{message}</p></div>;
}

function ResultView({ result }: { result: CheckResult }) {
  const pass = result.status === "PASS";
  const rate = Math.max(0, Math.min(100, result.pass_rate));
  return (
    <>
      <div className="result-meta"><span className={`status ${pass ? "pass" : "fail"}`}>{result.status}</span><span className="result-target" title={`${result.table}.${result.column}`}>{result.table}.{result.column}</span></div>
      <div className="score"><strong>{rate.toFixed(2)}<small>%</small></strong><span>pass rate</span></div>
      <div className="progress-track" aria-label={`${rate.toFixed(2)} percent pass rate`}><span className={pass ? "" : "failed"} style={{ width: `${rate}%` }} /></div>
      <div className="stats">
        <Stat label="Total rows" value={result.total_rows} />
        <Stat label="Valid rows" value={result.valid_rows} />
        <Stat label="Failed rows" value={result.failed_rows} />
      </div>
      <p className="result-description">{result.check_name}<br /><span>Pass threshold {result.threshold}% · {result.dimension}</span></p>
      {result.details && <p className="result-details">{result.details}</p>}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="stat"><span>{label}</span><strong>{value.toLocaleString()}</strong></div>;
}

function coerceRuleValue(value: string): string | number {
  if (value !== "" && Number.isFinite(Number(value))) return Number(value);
  return value;
}

function explainApiError(body: unknown, status: number): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return detail.map((item) => {
      if (item && typeof item === "object" && "msg" in item) return String((item as { msg: unknown }).msg);
      return String(item);
    }).join("; ");
  }
  return `Request failed (${status}). Review the connection and rule settings.`;
}

export default App;
