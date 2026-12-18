/**
 * Project page: Sightline mission control. Shows the probability map, where to search next,
 * the detections and recent decisions, and starts or resets the training mission.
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
  Link,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  User,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const DECISION = {
  pending: { text: 'Needs review', appearance: 'moved' },
  confirmed: { text: 'Person', appearance: 'removed' },
  dismissed: { text: 'Not a person', appearance: 'default' },
  unsure: { text: 'Unsure', appearance: 'inprogress' },
};

async function call(name, payload) {
  const res = await invoke(name, payload);
  if (!res?.ok) throw new Error(res?.error ?? 'Something went wrong');
  return res.data;
}

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [confirmReset, setConfirmReset] = useState(false);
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
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e.message);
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
      {data && !data.started && (
        <SectionMessage appearance="information" title="No mission running in this project">
          <Text>
            Start a training mission to see Sightline work end to end. It replays a drone sweep of real aerial test
            photos on a simulated flight path: about 36 detections arrive as Jira issues in six waves, and the
            probability map updates as you confirm or dismiss them. Everything it creates is labelled
            sightline-training, and Reset mission removes it.
          </Text>
          <ButtonGroup>
            <Button appearance="primary" isLoading={busy === 'start'} onClick={() => run('start', () => call('startTraining'))}>
              Start training mission
            </Button>
          </ButtonGroup>
        </SectionMessage>
      )}
      {data?.started && <Mission data={data} busy={busy} run={run} />}
      {data?.started && (
        <Box>
          {!confirmReset ? (
            <Button appearance="subtle" isDisabled={!!busy} onClick={() => setConfirmReset(true)}>
              Reset mission
            </Button>
          ) : (
            <Inline space="space.100" alignBlock="center">
              <Text>Delete every issue this training mission created, and its map?</Text>
              <Button
                appearance="danger"
                isLoading={busy === 'reset'}
                onClick={() =>
                  run('reset', async () => {
                    await call('resetMission');
                    setConfirmReset(false);
                  })
                }
              >
                Delete and reset
              </Button>
              <Button appearance="subtle" onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
            </Inline>
          )}
        </Box>
      )}
    </Stack>
  );
};

const Mission = ({ data, busy, run }) => {
  const pending = data.detections.filter((d) => d.decision === 'pending').length;
  const sweeping = data.wavesReleased < data.totalWaves;
  return (
    <Stack space="space.200">
      <Text>
        <Strong>{data.name}.</Strong> {data.simulatedPath ? 'Real aerial test photos on a simulated flight path; no real search.' : ''}
      </Text>
      {sweeping ? (
        <Stack space="space.050">
          <Text>
            Drone sweep: wave {data.wavesReleased} of {data.totalWaves}, {data.detections.length} detections so far.
          </Text>
          <ProgressBar value={data.wavesReleased / data.totalWaves} ariaLabel="Drone sweep progress" />
        </Stack>
      ) : (
        <Text>
          Drone sweep complete: {data.detections.length} detections, {pending} still need review.
        </Text>
      )}

      <Heading as="h2">Review queue</Heading>
      {data.queue ? (
        <Stack space="space.100">
          <Text>
            {data.queue.remaining} detections need a decision ({data.queue.highConfidence} at 50% confidence or more). Most
            confident first:
          </Text>
          <Inline space="space.200" alignBlock="start" shouldWrap>
            <Image src={data.queue.crop} alt={`Photo crop around detection ${data.queue.id}`} size="medium" />
            <Stack space="space.100">
              <Text>
                <Strong>{data.queue.id}</Strong>: {pct(data.queue.confidence)} confidence, sector {data.queue.sector},{' '}
                <Link href={`/browse/${data.queue.issueKey}`}>{data.queue.issueKey}</Link>
              </Text>
              <Text>Is this a person?</Text>
              <ButtonGroup>
                {[
                  ['confirmed', 'Person'],
                  ['dismissed', 'Not a person'],
                  ['unsure', 'Unsure'],
                ].map(([decision, label]) => (
                  <Button
                    key={decision}
                    isLoading={busy === `q-${decision}`}
                    isDisabled={!!busy && busy !== 'waves'}
                    onClick={() =>
                      run(`q-${decision}`, () => call('decideFromPage', { issueKey: data.queue.issueKey, decision }))
                    }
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
        <Text>{data.detections.length ? 'Every detection has a decision.' : 'Waiting for the first detections.'}</Text>
      )}

      <Heading as="h2">Where to search next</Heading>
      {data.recommendations.map((r, i) => (
        <Inline key={r.sector} space="space.150" alignBlock="center" shouldWrap>
          <Lozenge appearance={i === 0 ? 'success' : 'default'}>
            {i + 1}. Sector {r.sector}
          </Lozenge>
          <Text>
            {r.confirmedSighting ? 'Confirmed sighting here. ' : ''}
            {r.reason}
          </Text>
          <Button
            appearance={i === 0 ? 'primary' : 'default'}
            isLoading={busy === `assign-${r.sector}`}
            isDisabled={!!busy && busy !== 'waves'}
            onClick={() => run(`assign-${r.sector}`, () => call('createAssignment', { sector: r.sector }))}
          >
            Assign a team to {r.sector}
          </Button>
        </Inline>
      ))}

      <Heading as="h2">Probability map</Heading>
      <Image src={data.mapSvg} alt="Search probability map with sectors, detections and the last known point" />
      <Text>
        Darker cells are more likely to hold the person. Dots are detections: orange needs review, red is a confirmed
        person, grey is not a person, blue is unsure. Probability outside the mapped area: {pct(data.outside)}.
        Sightline never declares an area empty: it reports how thoroughly each sector has been searched (POD).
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

      <Heading as="h2">Detections</Heading>
      <DynamicTable
        rowsPerPage={10}
        head={{ cells: [{ content: 'Detection' }, { content: 'Sector' }, { content: 'Confidence' }, { content: 'Decision' }, { content: 'Issue' }] }}
        rows={data.detections.map((d) => ({
          key: d.id,
          cells: [
            { content: d.id },
            { content: d.sector },
            { content: pct(d.confidence) },
            { content: <Lozenge appearance={DECISION[d.decision].appearance}>{DECISION[d.decision].text}</Lozenge> },
            { content: d.issueKey ? <Link href={`/browse/${d.issueKey}`}>{d.issueKey}</Link> : '' },
          ],
        }))}
      />

      <Heading as="h2">Decision log</Heading>
      {data.events.length === 0 ? (
        <Text>No decisions yet. Open a detection issue and use the Sightline detection panel.</Text>
      ) : (
        data.events.map((e) => (
          <Inline key={`${e.at}-${e.what}`} space="space.100" alignBlock="center" shouldWrap>
            <Text>{new Date(e.at).toLocaleString()}</Text>
            {e.by ? <User accountId={e.by} /> : null}
            <Text>{e.what}</Text>
            {e.issueKey ? <Link href={`/browse/${e.issueKey}`}>{e.issueKey}</Link> : null}
          </Inline>
        ))
      )}
      <Text>{data.attribution}</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
