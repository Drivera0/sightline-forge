/**
 * Issue panel. On a detection issue: the photo crop and Confirm / Not a person / Unsure.
 * On a sector assignment: record how thoroughly the sector was searched (POD).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  ButtonGroup,
  Checkbox,
  Image,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  User,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

// The rovo:agent module in manifest.yml.
const AGENT = { key: 'search-coordinator', name: 'Search Coordinator' };

/** Opens the Search Coordinator in Rovo chat with a prompt. Renders nothing where Rovo is off. */
const AskCoordinator = ({ label, prompt }) => {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => rovo.isEnabled())
      .then((on) => live && setEnabled(on === true))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (!enabled) return null;
  return (
    <Button appearance="subtle" onClick={() => rovo.open({ type: 'forge', agentKey: AGENT.key, agentName: AGENT.name, prompt }).catch(() => {})}>
      {label}
    </Button>
  );
};

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
/** "223 m N of the last known point", or "at the last known point" within 10 m of it. */
const fromLkpText = ({ distanceM, bearing }, start = false) => (Math.round(distanceM) < 10 ? `${start ? 'At' : 'at'} the last known point` : `${Math.round(distanceM)} m ${bearing} of the last known point`);
const DECISION = {
  pending: { text: 'Needs review', appearance: 'moved' },
  confirmed: { text: 'Person', appearance: 'success' },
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
      {view?.kind === 'stale' && (
        <Text>
          {view.earlierMission
            ? 'This issue belongs to an earlier Sightline mission in this project, not the one running now. It is kept as part of that record; the numbers of the current mission are not shown here.'
            : 'This issue belongs to a mission that has ended or was reset. It is kept as part of the record.'}
        </Text>
      )}
      {view?.kind === 'document' && (
        <Text>This is a Sightline after-action report. Its description is the record; write a new one from the Sightline mission page or ask the Search Coordinator agent.</Text>
      )}
      {view?.kind === 'detection' && <Detection view={view} busy={busy} act={act} />}
      {view?.kind === 'assignment' && <Assignment view={view} busy={busy} act={act} />}
    </Stack>
  );
};

const Detection = ({ view, busy, act }) => {
  const report = view.source === 'report';
  const labels = report
    ? { confirmed: 'Credible lead', dismissed: 'Not credible', unsure: 'Unsure', pending: 'Needs review' }
    : { confirmed: 'Person', dismissed: 'Not a person', unsure: 'Unsure', pending: 'Needs review' };
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Strong>{view.id}</Strong>
        <Lozenge appearance={DECISION[view.decision].appearance}>{labels[view.decision]}</Lozenge>
        {report && <Lozenge>{view.reportKind === 'clue' ? 'Clue' : 'Sighting'} report</Lozenge>}
      </Inline>
      {view.crop && <Image src={view.crop} alt={`Photo crop around detection ${view.id}`} size="large" />}
      {report ? (
        <Stack space="space.050">
          <Text>
            <Strong>Reported:</Strong> {view.note}
          </Text>
          <Text>
            Sector {view.sector}, {view.lat.toFixed(5)}, {view.lon.toFixed(5)}. {fromLkpText(view.fromLkp, true)}.
          </Text>
          {view.reportedBy && (
            <Inline space="space.050" alignBlock="center">
              <Text>Reported by</Text>
              <User accountId={view.reportedBy} />
              <Text>{new Date(view.reportedAt).toLocaleString()}</Text>
            </Inline>
          )}
        </Stack>
      ) : (
        <Text>
          {view.confidence == null ? 'Confidence not given' : `Detector confidence ${pct(view.confidence)}`}. Sector {view.sector}, {view.lat.toFixed(5)}, {view.lon.toFixed(5)},{' '}
          {fromLkpText(view.fromLkp)}. {view.frame ? `Photo ${view.frame}.` : 'Imported detection, no photo in the app.'}
        </Text>
      )}
      <Text>{report ? 'Is this a credible lead?' : 'Is this a person?'}</Text>
      <ButtonGroup>
        {['confirmed', 'dismissed', 'unsure'].map((d) => (
          <Button
            key={d}
            appearance={view.decision === d ? 'primary' : 'default'}
            isLoading={busy === d}
            isDisabled={!!busy}
            onClick={() => act(d, 'decide', { decision: d })}
          >
            {labels[d]}
          </Button>
        ))}
      </ButtonGroup>
      {view.decidedBy && (
        <Inline space="space.050" alignBlock="center">
          <Text>Decided by</Text>
          <User accountId={view.decidedBy} />
          <Text>{new Date(view.decidedAt).toLocaleString()}</Text>
        </Inline>
      )}
      <Text>
        {report
          ? 'Credible lead moves this sector to the top of the search recommendations. Not credible closes it without changing the map, because nobody searched the ground. Unsure keeps it held. Every decision is logged as a comment.'
          : `Person flags the sector for a ground team and puts it first in the recommendations. Not a person counts the area around it as reviewed at ${pct(view.reviewPod)} POD. Unsure keeps it held: no search credit until someone decides. Every decision is logged as a comment.`}
      </Text>
      {view.simulatedPath && view.attribution && <Text>Training mission: {view.attribution}</Text>}
      <AskCoordinator
        label={`Ask the Coordinator about this ${report ? 'report' : 'detection'}`}
        prompt={`Tell me about ${report ? 'report' : 'detection'} ${view.id} in sector ${view.sector}: how it changes where we search next, and what happens to the map if I mark it ${report ? 'not credible' : 'not a person'}.`}
      />
    </Stack>
  );
};

/**
 * The team's optional debrief, sent with the POD only when filled in: an incomplete search, clues
 * found, areas not covered or hazards. Empty fields leave the POD buttons doing what they always did.
 */
const debriefPayload = ({ incomplete, covered, clues, notCovered }) => ({
  ...(incomplete ? { completed: false, ...(covered ? { covered: Number(covered.value) } : {}) } : {}),
  ...(clues.trim() ? { clues: clues.trim() } : {}),
  ...(notCovered.trim() ? { notCovered: notCovered.trim() } : {}),
});

/** How much of the sector an incomplete search covered, as on the mission page. */
const SHARES = [
  { label: 'about a quarter', value: '25' },
  { label: 'about half', value: '50' },
  { label: 'about three quarters', value: '75' },
];

const Debrief = ({ debrief }) => (
  <Stack space="space.050">
    {debrief.completed === false && (
      <Text>{debrief.covered != null ? `Incomplete search: about ${pct(debrief.covered)} of the sector was searched.` : 'Incomplete search: the POD covers only the part searched.'}</Text>
    )}
    {debrief.clues && (
      <Text>
        <Strong>Clues found:</Strong> {debrief.clues}
      </Text>
    )}
    {debrief.notCovered && (
      <Text>
        <Strong>Not covered or hazards:</Strong> {debrief.notCovered}
      </Text>
    )}
  </Stack>
);

const Assignment = ({ view, busy, act }) => {
  const [incomplete, setIncomplete] = useState(false);
  const [covered, setCovered] = useState(null); // the share searched, one of SHARES; an incomplete search needs it
  const needShare = incomplete && !covered;
  const [clues, setClues] = useState('');
  const [notCovered, setNotCovered] = useState('');
  return (
  <Stack space="space.150">
    <Inline space="space.100" alignBlock="center">
      <Strong>Search sector {view.sector}</Strong>
      <Lozenge appearance={view.status === 'searched' ? 'success' : view.status === 'recalled' ? 'default' : view.returned ? 'moved' : 'inprogress'}>
        {view.status === 'searched' ? `Searched at ${pct(view.pod)} POD` : view.status === 'recalled' ? 'Recalled' : view.returned ? 'Team back, result needed' : 'Team out'}
      </Lozenge>
    </Inline>
    {view.earlier && (
      <Text>
        This is an earlier assignment for sector {view.sector}. The sector's current assignment is {view.currentIssueKey}; record new results there.
      </Text>
    )}
    <Text>
      Now: {pct(view.poa)} chance the person is in {view.sector}; searched so far to {pct(view.coverage)} POD.
    </Text>
    {view.status === 'searched' && view.podNote && <Text>{view.podNote}</Text>}
    {view.status === 'searched' && view.debrief && <Debrief debrief={view.debrief} />}
    {view.status !== 'searched' && view.status !== 'recalled' && (
      <AskCoordinator label="Brief this team" prompt={`Brief the team for sector ${view.sector}.`} />
    )}
    {view.returned && (
      <SectionMessage appearance="warning" title="The team is back. Record their result.">
        <Text>This assignment was moved to done in Jira, but the map has not changed yet: it needs to know how thoroughly the team searched.</Text>
      </SectionMessage>
    )}
    {view.status === 'recalled' ? (
      <Text>This team was recalled after the person was found. No search result is recorded for this sector, so the map did not change.</Text>
    ) : view.status !== 'searched' ? (
      <Stack space="space.100">
        <Text>When the team reports back with nobody found, record how thoroughly they searched:</Text>
        <ButtonGroup>
          {view.podChoices.map((p) => (
            <Button key={p} isLoading={busy === String(p)} isDisabled={!!busy || needShare} onClick={() => act(String(p), 'completeAssignment', { pod: p, ...debriefPayload({ incomplete, covered, clues, notCovered }) })}>
              {`Searched at ${Math.round(p * 100)}% POD`}
            </Button>
          ))}
        </ButtonGroup>
        <Checkbox label="Incomplete search" name="incomplete" isChecked={incomplete} isDisabled={!!busy} onChange={(e) => setIncomplete(!!e?.target?.checked)} />
        {incomplete && (
          <Stack space="space.050">
            <Label labelFor="sightline-covered">Share of the sector searched</Label>
            <Select inputId="sightline-covered" name="covered" options={SHARES} value={covered} placeholder="Choose" isDisabled={!!busy} onChange={(o) => setCovered(o ?? null)} />
            <Text>{needShare ? 'Pick the share searched, then the POD for that part.' : `Now pick the POD for the part they searched. The map credits the sector at that POD times ${covered.value}%.`}</Text>
          </Stack>
        )}
        <Label labelFor="sightline-clues">Clues found</Label>
        <Textfield id="sightline-clues" name="clues" maxLength={500} isDisabled={!!busy} value={clues} onChange={(e) => setClues(e?.target?.value ?? '')} />
        <Label labelFor="sightline-not-covered">Not covered or hazards</Label>
        <Textfield id="sightline-not-covered" name="notCovered" maxLength={500} isDisabled={!!busy} value={notCovered} onChange={(e) => setNotCovered(e?.target?.value ?? '')} />
        <Text>Optional. Fill these in before clicking the POD. Report each clue with Report a sighting so it becomes its own issue.</Text>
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
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
