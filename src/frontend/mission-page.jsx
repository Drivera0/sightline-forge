/**
 * Project page: Sightline mission control. Starts a training or real mission, shows the probability
 * map, the review queue, where to search next, detections, field reports and the decision log, and
 * writes the after-action report.
 */
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Heading,
  Image,
  Inline,
  Label,
  Link,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  User,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const DECISION = {
  drone: {
    pending: { text: 'Needs review', appearance: 'moved' },
    confirmed: { text: 'Person', appearance: 'removed' },
    dismissed: { text: 'Not a person', appearance: 'default' },
    unsure: { text: 'Unsure', appearance: 'inprogress' },
  },
  report: {
    pending: { text: 'Needs review', appearance: 'moved' },
    confirmed: { text: 'Credible lead', appearance: 'removed' },
    dismissed: { text: 'Not credible', appearance: 'default' },
    unsure: { text: 'Unsure', appearance: 'inprogress' },
  },
};
const decisionOf = (d) => DECISION[d.source === 'report' ? 'report' : 'drone'][d.decision];

async function call(name, payload) {
  const res = await invoke(name, payload);
  if (!res?.ok) throw new Error(res?.error ?? 'Something went wrong');
  return res.data;
}

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const releasing = useRef(false);

  const refresh = async () => {
    try {
      setData(await call('getMission'));
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  // Release the remaining sweep waves one by one, so detections arrive the way a live flight would.
  const releaseRemaining = async () => {
    if (releasing.current) return;
    releasing.current = true;
    try {
      let done = false;
      while (!done) {
        await refresh();
        await new Promise((r) => setTimeout(r, 2500));
        const res = await call('releaseNextWave');
        done = res.done;
      }
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      releasing.current = false;
      setBusy(null);
    }
  };

  useEffect(() => {
    if (data?.started && data.wavesReleased < data.totalWaves && !releasing.current) {
      setBusy('waves');
      releaseRemaining();
    }
  }, [data?.started, data?.wavesReleased]);

  const run = async (label, fn) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      if (typeof msg === 'string') setNotice(msg);
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      if (label !== 'waves') setBusy(null);
    }
  };

  if (!data && !error) return <Spinner label="Loading mission" />;

  return (
    <Stack space="space.200">
      <Heading as="h1">Sightline mission control</Heading>
      {error && (
        <SectionMessage appearance="error" title="That didn't work">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance="success">
          <Text>{notice}</Text>
        </SectionMessage>
      )}
      {data && !data.started && <StartScreen busy={busy} run={run} />}
      {data?.started && <Mission data={data} busy={busy} run={run} />}
      {data?.started && <EndMission data={data} busy={busy} run={run} />}
    </Stack>
  );
};

const StartScreen = ({ busy, run }) => {
  const [showLive, setShowLive] = useState(false);
  const [form, setForm] = useState({ name: '', lat: '', lon: '', radiusM: '1000', priorScaleM: '400' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <Stack space="space.200">
      <Text>
        Sightline turns a search for a missing person into Jira work: drone detections and field reports become
        issues, every decision is logged, and a probability map shows where the person most likely is and how
        thoroughly each sector has been searched. It never declares an area empty.
      </Text>
      <SectionMessage appearance="information" title="Try it: training mission (about 1 minute)">
        <Text>
          Replays a drone sweep of real aerial test photos on a simulated flight path over Mount Seymour: 36
          detections arrive as Jira issues in six waves, and the map updates as you review them. Everything it
          creates is labelled sightline-training, and Reset mission deletes it.
        </Text>
        <ButtonGroup>
          <Button appearance="primary" isLoading={busy === 'start'} isDisabled={!!busy} onClick={() => run('start', () => call('startTraining'))}>
            Start training mission
          </Button>
          <Button appearance="subtle" onClick={() => setShowLive(!showLive)}>
            {showLive ? 'Hide real mission form' : 'Start a real mission instead'}
          </Button>
        </ButtonGroup>
      </SectionMessage>
      {showLive && (
        <Stack space="space.100">
          <Heading as="h2">Start a real mission</Heading>
          <Text>
            Enter the last known point (LKP). Sightline maps a square around it in 16 sectors and starts the
            probability map from distance to the LKP. Searchers then file reports and record how thoroughly each
            sector was searched. Issues are labelled sightline-mission and are kept when the mission ends.
          </Text>
          <Label labelFor="m-name">Mission name</Label>
          <Textfield id="m-name" value={form.name} onChange={set('name')} placeholder="Overdue hiker, Lynn Peak" />
          <Inline space="space.200" shouldWrap>
            <Stack space="space.050">
              <Label labelFor="m-lat">LKP latitude</Label>
              <Textfield id="m-lat" value={form.lat} onChange={set('lat')} placeholder="49.3700" />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="m-lon">LKP longitude</Label>
              <Textfield id="m-lon" value={form.lon} onChange={set('lon')} placeholder="-122.9450" />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="m-radius">Search radius (m)</Label>
              <Textfield id="m-radius" value={form.radiusM} onChange={set('radiusM')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="m-scale">Typical travel distance (m)</Label>
              <Textfield id="m-scale" value={form.priorScaleM} onChange={set('priorScaleM')} />
            </Stack>
          </Inline>
          <Text>
            Typical travel distance sets how fast the starting probability falls off from the LKP. Use your
            agency's lost-person statistics for the subject; a larger number spreads the search wider.
          </Text>
          <ButtonGroup>
            <Button
              appearance="primary"
              isLoading={busy === 'live'}
              isDisabled={!!busy}
              onClick={() => run('live', async () => (await call('startLive', form), 'Mission started.'))}
            >
              Start real mission
            </Button>
          </ButtonGroup>
        </Stack>
      )}
    </Stack>
  );
};

const EndMission = ({ data, busy, run }) => {
  const [confirm, setConfirm] = useState(false);
  const training = data.kind === 'training';
  return (
    <Box>
      {!confirm ? (
        <Button appearance="subtle" isDisabled={!!busy} onClick={() => setConfirm(true)}>
          {training ? 'Reset mission' : 'End mission'}
        </Button>
      ) : (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text>
            {training
              ? 'Delete every issue this training mission created, and its map?'
              : 'End this mission? Its issues stay in Jira as the record; the map and recommendations are cleared. Write the after-action report first.'}
          </Text>
          <Button
            appearance={training ? 'danger' : 'warning'}
            isLoading={busy === 'reset'}
            onClick={() =>
              run('reset', async () => {
                const r = await call('resetMission');
                setConfirm(false);
                return training ? `Training mission reset: ${r.deleted} issues deleted.` : 'Mission ended. Its issues are kept.';
              })
            }
          >
            {training ? 'Delete and reset' : 'End mission'}
          </Button>
          <Button appearance="subtle" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
        </Inline>
      )}
    </Box>
  );
};

const ReportForm = ({ data, busy, run }) => {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ kind: 'sighting', lat: '', lon: '', note: '' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  if (!open) {
    return (
      <Button isDisabled={!!busy && busy !== 'waves'} onClick={() => setOpen(true)}>
        Report a sighting or clue
      </Button>
    );
  }
  return (
    <Stack space="space.100">
      <Heading as="h3">Report a sighting or clue</Heading>
      <ButtonGroup>
        <Button appearance={form.kind === 'sighting' ? 'primary' : 'default'} onClick={() => setForm({ ...form, kind: 'sighting' })}>
          Sighting
        </Button>
        <Button appearance={form.kind === 'clue' ? 'primary' : 'default'} onClick={() => setForm({ ...form, kind: 'clue' })}>
          Clue
        </Button>
      </ButtonGroup>
      <Inline space="space.200" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="r-lat">Latitude</Label>
          <Textfield id="r-lat" value={form.lat} onChange={set('lat')} placeholder={data.lkp.lat.toFixed(4)} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="r-lon">Longitude</Label>
          <Textfield id="r-lon" value={form.lon} onChange={set('lon')} placeholder={data.lkp.lon.toFixed(4)} />
        </Stack>
      </Inline>
      <Label labelFor="r-note">What was seen or found, and by whom</Label>
      <TextArea id="r-note" value={form.note} onChange={set('note')} placeholder="Red jacket seen near the creek crossing, reported by Team 2" />
      <ButtonGroup>
        <Button
          appearance="primary"
          isLoading={busy === 'report'}
          isDisabled={!!busy && busy !== 'waves'}
          onClick={async () => {
            const ok = await run('report', async () => {
              const r = await call('reportSighting', form);
              return `Report ${r.id} filed as ${r.issueKey} in sector ${r.sector}.`;
            });
            if (ok) {
              setForm({ kind: 'sighting', lat: '', lon: '', note: '' });
              setOpen(false);
            }
          }}
        >
          File report
        </Button>
        <Button appearance="subtle" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </ButtonGroup>
    </Stack>
  );
};

const Mission = ({ data, busy, run }) => {
  const pending = data.detections.filter((d) => d.decision === 'pending').length;
  const sweeping = data.totalWaves > 0 && data.wavesReleased < data.totalWaves;
  const free = !busy || busy === 'waves';
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={data.kind === 'training' ? 'new' : 'success'} isBold>
          {data.kind === 'training' ? 'Training' : 'Real mission'}
        </Lozenge>
        <Strong>{data.name}</Strong>
        <Text>
          LKP {data.lkp.lat.toFixed(5)}, {data.lkp.lon.toFixed(5)} · {data.areaKm2.toFixed(2)} km² in 16 sectors
        </Text>
      </Inline>
      {data.simulatedPath && <Text>Real aerial test photos on a simulated flight path; no real person is missing.</Text>}
      {sweeping ? (
        <Stack space="space.050">
          <Text>
            Drone sweep: wave {data.wavesReleased} of {data.totalWaves}, {data.detections.length} detections so far.
          </Text>
          <ProgressBar value={data.wavesReleased / data.totalWaves} ariaLabel="Drone sweep progress" />
        </Stack>
      ) : (
        <Text>
          {data.totalWaves > 0 ? 'Drone sweep complete. ' : ''}
          {data.detections.length} detections and reports, {pending} still need review.
        </Text>
      )}

      <Heading as="h2">Review queue</Heading>
      {data.queue ? (
        <Stack space="space.100">
          <Text>
            {data.queue.remaining} need a decision ({data.queue.highConfidence} at 50% confidence or more). Most
            confident first; field reports come first.
          </Text>
          <Inline space="space.200" alignBlock="start" shouldWrap>
            {data.queue.crop && <Image src={data.queue.crop} alt={`Photo crop around detection ${data.queue.id}`} size="medium" />}
            <Stack space="space.100">
              <Text>
                <Strong>{data.queue.id}</Strong>:{' '}
                {data.queue.source === 'report'
                  ? `field report (${data.queue.kind}): ${data.queue.note}`
                  : `${pct(data.queue.confidence)} detector confidence`}
                , sector {data.queue.sector}, <Link href={`/browse/${data.queue.issueKey}`}>{data.queue.issueKey}</Link>
              </Text>
              <Text>{data.queue.source === 'report' ? 'Is this a credible lead?' : 'Is this a person?'}</Text>
              <ButtonGroup>
                {[
                  ['confirmed', data.queue.source === 'report' ? 'Credible lead' : 'Person'],
                  ['dismissed', data.queue.source === 'report' ? 'Not credible' : 'Not a person'],
                  ['unsure', 'Unsure'],
                ].map(([decision, label]) => (
                  <Button
                    key={decision}
                    isLoading={busy === `q-${decision}`}
                    isDisabled={!free}
                    onClick={() => run(`q-${decision}`, () => call('decideFromPage', { issueKey: data.queue.issueKey, decision }))}
                  >
                    {label}
                  </Button>
                ))}
              </ButtonGroup>
              <Text>The decision is logged on the issue as a comment, and the map updates.</Text>
            </Stack>
          </Inline>
        </Stack>
      ) : (
        <Text>{data.detections.length ? 'Every detection and report has a decision.' : 'Nothing to review yet.'}</Text>
      )}
      <ReportForm data={data} busy={busy} run={run} />

      <Heading as="h2">Where to search next</Heading>
      {data.recommendations.length === 0 && <Text>Every sector has an open assignment. Record the results of those searches first.</Text>}
      {data.recommendations.map((r, i) => (
        <Inline key={`rec-${i}`} space="space.150" alignBlock="center" shouldWrap>
          <Lozenge appearance={i === 0 ? 'success' : 'default'}>
            {i + 1}. Sector {r.sector}
          </Lozenge>
          <Text>{r.reason}</Text>
          <Button
            appearance={i === 0 ? 'primary' : 'default'}
            isLoading={busy === `assign-${r.sector}`}
            isDisabled={!free}
            onClick={() =>
              run(`assign-${r.sector}`, async () => {
                const a = await call('createAssignment', { sector: r.sector });
                return `Created ${a.issueKey}: search sector ${a.sector}. The team records its POD on that issue.`;
              })
            }
          >
            Assign a team to {r.sector}
          </Button>
        </Inline>
      ))}
      <Text>Ask the Search Coordinator agent in Rovo the same question: it reads this mission and proposes the next sector for you to approve.</Text>

      <Heading as="h2">Probability map</Heading>
      <Image src={data.mapSvg} alt="Search probability map with sectors, detections, reports and the last known point" />
      <Text>
        Darker cells are more likely to hold the person. Orange needs review, red is a confirmed person or credible
        lead, grey was dismissed, blue is unsure. Probability outside the mapped area: {pct(data.outside)}
        {data.outside > 0.2 ? ' — consider widening the search area.' : '.'} Sightline never declares an area
        empty: it reports how thoroughly each sector has been searched (POD).
      </Text>

      <Heading as="h2">Sectors</Heading>
      <DynamicTable
        head={{
          cells: [{ content: 'Sector' }, { content: 'Chance person is here (POA)' }, { content: 'Searched so far (POD)' }, { content: 'Assignment' }],
        }}
        rows={data.sectors.map((s) => ({
          key: s.sector,
          cells: [
            { content: s.sector },
            { content: pct(s.poa) },
            { content: pct(s.coverage) },
            {
              content: s.assignment ? (
                <Link href={`/browse/${s.assignment.issueKey}`}>
                  {s.assignment.issueKey} ({s.assignment.status === 'searched' ? `searched at ${pct(s.assignment.pod)}` : 'open'})
                </Link>
              ) : (
                ''
              ),
            },
          ],
        }))}
      />

      <Heading as="h2">Detections and reports</Heading>
      {data.detections.length === 0 ? (
        <Text>None yet.</Text>
      ) : (
        <DynamicTable
          rowsPerPage={10}
          head={{ cells: [{ content: 'ID' }, { content: 'Source' }, { content: 'Sector' }, { content: 'Confidence' }, { content: 'Decision' }, { content: 'Issue' }] }}
          rows={data.detections.map((d) => ({
            key: d.id,
            cells: [
              { content: d.id },
              { content: d.source === 'report' ? `Report (${d.kind})` : 'Drone' },
              { content: d.sector },
              { content: d.confidence === null ? '-' : pct(d.confidence) },
              { content: <Lozenge appearance={decisionOf(d).appearance}>{decisionOf(d).text}</Lozenge> },
              { content: d.issueKey ? <Link href={`/browse/${d.issueKey}`}>{d.issueKey}</Link> : '' },
            ],
          }))}
        />
      )}

      <Heading as="h2">Decision log</Heading>
      {data.events.length === 0 ? (
        <Text>No decisions yet.</Text>
      ) : (
        data.events.map((e, i) => (
          <Inline key={`ev-${i}`} space="space.100" alignBlock="center" shouldWrap>
            <Text>{new Date(e.at).toLocaleString()}</Text>
            {e.by ? <User accountId={e.by} /> : null}
            <Text>{e.what}</Text>
            {e.issueKey ? <Link href={`/browse/${e.issueKey}`}>{e.issueKey}</Link> : null}
          </Inline>
        ))
      )}

      <Heading as="h2">After-action report</Heading>
      <Text>Writes the mission's record as a Jira issue: summary, sector table, confirmed leads, the full decision log with who decided what and when, and the method's limits.</Text>
      <Box>
        <Button
          isLoading={busy === 'aar'}
          isDisabled={!free}
          onClick={() =>
            run('aar', async () => {
              const r = await call('createAfterActionReport');
              return `After-action report written as ${r.issueKey}.`;
            })
          }
        >
          Write after-action report
        </Button>
      </Box>
      {data.attribution && <Text>{data.attribution}</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
