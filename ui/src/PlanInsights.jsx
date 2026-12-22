/**
 * Plan insights: the page's buttons for the agent's stress-test and check-plan actions, so neither
 * depends on Rovo. Self-contained: it calls its own resolvers and keeps its own state.
 *
 * Shows
 *   - fragility: the recorded team searches the plan rests on (only those that change the plan if the
 *     team's POD was overstated), searches with the same effect on one line, each search with its own
 *     Verify button (a create-assignment with verify, a button click by the user, labelled
 *     sightline-verify and linked to the earlier assignment);
 *   - the cheapest search that would change pick 1, and one that would change nothing;
 *   - the questions whose answers change the plan, or "Nothing else you could tell me changes this plan.";
 *   - "Check plan": does the approved plan still hold, did a write not land, or should it be re-planned,
 *     with the one write to approve as a button.
 * Every line is the backend's text, shown as given.
 *
 * Props (all optional):
 *   refreshKey  any value; when it changes the stress test reloads (pass something that changes with the
 *               mission's records, for example the number of events). Default ''.
 *   teams       number of teams to test the plan for (1 to 6). Default: the backend's 3.
 *   free        false while the person is marked found or the user cannot create issues: write buttons
 *               are disabled. Default true.
 *   onChanged   called with no arguments after a write made from this card (a verification search or
 *               the check's write), so the page can reload the mission. Default none.
 *
 * Resolvers used: stressTest { teams }, checkPlan {}, createAssignment { sector, verify?, planId? }.
 * Mount: <PlanInsights refreshKey={data.events?.length ?? 0} free={!data.found} onChanged={reload} />
 */
import React, { useCallback, useEffect, useState } from 'react';
import { call } from './api.js';
import { Btn } from './panels.jsx';
import Popover from './Popover.jsx';

const STATUS_LABEL = {
  holds: 'Plan holds',
  'write-missing': 'A write did not land',
  replan: 'Re-plan',
  done: 'Plan done',
  over: 'Search over',
  'no-plan': 'No approved plan',
};

export default function PlanInsights({ refreshKey = '', teams = undefined, free = true, onChanged = undefined }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(null);
  const [done, setDone] = useState(null);

  const load = useCallback(() => {
    let live = true;
    setLoading(true);
    setError(null);
    call('stressTest', teams ? { teams } : {}).then(
      (d) => live && (setData(d), setLoading(false)),
      (e) => live && (setError(e.message ?? String(e)), setLoading(false)),
    );
    return () => {
      live = false;
    };
  }, [teams]);
  useEffect(() => load(), [load, refreshKey]);

  const runCheck = async () => {
    setChecking(true);
    try {
      setCheck(await call('checkPlan', { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
    } catch (e) {
      setCheck({ status: 'error', says: e.message ?? String(e) });
    } finally {
      setChecking(false);
    }
  };

  const write = async (key, inputs) => {
    setBusy(key);
    setDone(null);
    try {
      const r = await call('createAssignment', { sector: inputs.sector, ...(inputs.verify ? { verify: true } : {}), ...(inputs.planId ? { planId: inputs.planId } : {}) });
      setDone(`Created ${r.issueKey} for sector ${r.sector}.`);
      onChanged?.();
      load();
    } catch (e) {
      setDone(e.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  const frag = data?.fragility ?? [];
  const cheap = data?.cheapestSearch ?? null;
  const qs = data?.questionsThatChangeThePlan ?? [];

  return (
    <section className="card plan-insights" aria-labelledby="plan-insights-h">
      <header>
        <h2 id="plan-insights-h">What would change the plan</h2>
        <span className="spacer" />
        <Btn kind="ghost" busy={loading} onClick={() => load()} aria-label="Refresh plan insights">
          Refresh
        </Btn>
        <Btn busy={checking} onClick={runCheck}>
          Check plan
        </Btn>
      </header>
      <div className="body">
        {error ? <p className="error">{error}</p> : null}
        {data?.message ? <p>{data.message}</p> : null}
        {check ? (
          <div className={`plan-check plan-check-${check.status}`} role="status">
            <p>
              <strong>{STATUS_LABEL[check.status] ?? 'Plan check'}:</strong> {check.says}
            </p>
            {check.writeToApprove ? (
              <Btn disabled={!free} busy={busy === 'check'} onClick={() => write('check', check.writeToApprove.inputs)}>
                {check.writeToApprove.what}
              </Btn>
            ) : null}
          </div>
        ) : null}
        {data && !data.message ? (
          <>
            <div className="pi-section">
              <h3 className="pi-h">Cheapest search that would change the plan</h3>
              <p>{cheap ? cheap.says : 'No plan to test.'}</p>
              {cheap?.assumptions ? (
                <div className="pi-note">
                  <Popover label="How this is costed" buttonClass="linklike how-link" ariaLabel="How the search times are costed">
                    <p>{cheap.assumptions}</p>
                  </Popover>
                </div>
              ) : null}
            </div>
            {/* One headline (the cheapest search above) shows; the rest is one click away. */}
            <details className="pi-more">
              <summary>
                <span className="linklike">Details</span> <span className="muted">what the plan rests on</span>
              </summary>
            <div className="pi-section">
              <h3 className="pi-h">Searches the plan rests on</h3>
              {frag.length ? (
                <ul className="pi-list">
                  {frag.map((f) => {
                    // One line per effect; a line that names several searches gets one small Verify button per sector.
                    const searches = (f.searches ?? [f]).filter((x) => x.verifyWrite);
                    const many = (f.searches ?? [f]).length > 1;
                    return (
                      <li key={(f.searches ?? [f]).map((x) => `${x.sector}-${x.issueKey}`).join('|')}>
                        <span>{f.says}</span>
                        {searches.length ? (
                          <span className={many ? 'pi-verify-row' : undefined}>
                            {searches.map((x) => (
                              <Btn
                                key={`${x.sector}-${x.issueKey}`}
                                kind="ghost"
                                disabled={!free}
                                busy={busy === x.sector}
                                onClick={() => write(x.sector, x.verifyWrite.inputs)}
                                aria-label={`Create a verification search of ${x.sector}`}
                              >
                                {many ? `Verify ${x.sector}` : 'Verify this search'}
                              </Btn>
                            ))}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">{data.fragilityLine}</p>
              )}
            </div>
            <div className="pi-section">
              <h3 className="pi-h">Questions that change the plan</h3>
              {qs.length ? (
                <ol className="pi-list">
                  {qs.map((q) => (
                    <li key={q.ask}>{q.says}</li>
                  ))}
                </ol>
              ) : (
                <p className="muted">{data.questionsLine}</p>
              )}
            </div>
            {data.nothingWritten ? <p className="pi-note pi-foot">{data.nothingWritten}</p> : null}
            </details>
          </>
        ) : null}
        {done ? <p role="status">{done}</p> : null}
      </div>
    </section>
  );
}
