/**
 * Issue panel. On a detection issue: the photo crop and Confirm / Not a person / Unsure.
 * On a sector assignment: record how thoroughly the sector was searched (POD).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Image,
  Inline,
  Lozenge,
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
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    call('getIssueView').then(setView).catch((e) => setError(e.message));
  }, []);

  const act = async (label, name, payload) => {
    setBusy(label);
    setError(null);
    try {
      setView(await call(name, payload));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (!view && !error) return <Spinner label="Loading" />;
  return (
    <Stack space="space.150">
      {error && (
        <SectionMessage appearance="error" title="That didn't work">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {view?.kind === 'none' && (
        <Text>This issue is not part of a Sightline mission. Start one from the project's Sightline mission page.</Text>
      )}
      {view?.kind === 'stale' && <Text>This issue belongs to a mission that was reset.</Text>}
      {view?.kind === 'detection' && <Detection view={view} busy={busy} act={act} />}
      {view?.kind === 'assignment' && <Assignment view={view} busy={busy} act={act} />}
    </Stack>
  );
};

const Detection = ({ view, busy, act }) => (
  <Stack space="space.150">
    <Inline space="space.100" alignBlock="center">
      <Strong>{view.id}</Strong>
      <Lozenge appearance={DECISION[view.decision].appearance}>{DECISION[view.decision].text}</Lozenge>
    </Inline>
    <Image src={view.crop} alt={`Photo crop around detection ${view.id}`} size="large" />
    <Text>
      Detector confidence {pct(view.confidence)}. Sector {view.sector}, {view.lat.toFixed(5)}, {view.lon.toFixed(5)}. Photo{' '}
      {view.frame}.
    </Text>
    <Text>Is this a person?</Text>
    <ButtonGroup>
      <Button
        appearance={view.decision === 'confirmed' ? 'primary' : 'default'}
        isLoading={busy === 'confirmed'}
        isDisabled={!!busy}
        onClick={() => act('confirmed', 'decide', { decision: 'confirmed' })}
      >
        Person
      </Button>
      <Button
        appearance={view.decision === 'dismissed' ? 'primary' : 'default'}
        isLoading={busy === 'dismissed'}
        isDisabled={!!busy}
        onClick={() => act('dismissed', 'decide', { decision: 'dismissed' })}
      >
        Not a person
      </Button>
      <Button
        appearance={view.decision === 'unsure' ? 'primary' : 'default'}
        isLoading={busy === 'unsure'}
        isDisabled={!!busy}
        onClick={() => act('unsure', 'decide', { decision: 'unsure' })}
      >
        Unsure
      </Button>
    </ButtonGroup>
    {view.decidedBy && (
      <Inline space="space.050" alignBlock="center">
        <Text>Decided by</Text>
        <User accountId={view.decidedBy} />
        <Text>{new Date(view.decidedAt).toLocaleString()}</Text>
      </Inline>
    )}
    <Text>
      Person flags the sector for a ground team. Not a person counts the area around it as reviewed at {pct(view.reviewPod)} POD.
      Unsure keeps it held: no search credit until someone decides. Every decision is logged as a comment.
    </Text>
    {view.simulatedPath && <Text>Training mission: {view.attribution}</Text>}
  </Stack>
);

const Assignment = ({ view, busy, act }) => (
  <Stack space="space.150">
    <Inline space="space.100" alignBlock="center">
      <Strong>Search sector {view.sector}</Strong>
      <Lozenge appearance={view.status === 'searched' ? 'success' : 'inprogress'}>
        {view.status === 'searched' ? `Searched at ${pct(view.pod)} POD` : 'Open'}
      </Lozenge>
    </Inline>
    <Text>
      Now: {pct(view.poa)} chance the person is in {view.sector}; searched so far to {pct(view.coverage)} POD.
    </Text>
    {view.status !== 'searched' ? (
      <Stack space="space.100">
        <Text>When the team reports back with nobody found, record how thoroughly they searched:</Text>
        <ButtonGroup>
          {view.podChoices.map((p) => (
            <Button key={p} isLoading={busy === String(p)} isDisabled={!!busy} onClick={() => act(String(p), 'completeAssignment', { pod: p })}>
              {`Searched at ${Math.round(p * 100)}% POD`}
            </Button>
          ))}
        </ButtonGroup>
        <Text>The map then moves probability to other sectors. The sector is never declared empty.</Text>
      </Stack>
    ) : (
      view.searchedBy && (
        <Inline space="space.050" alignBlock="center">
          <Text>Recorded by</Text>
          <User accountId={view.searchedBy} />
          <Text>{new Date(view.searchedAt).toLocaleString()}</Text>
        </Inline>
      )
    )}
  </Stack>
);

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
