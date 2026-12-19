/**
 * A sample real mission a judge or new user can start in one click. It goes through the same code
 * as any real mission: startLive with this form, then importDetections with this CSV. No real person
 * is missing and no real incident or team is described; the place is a public trailhead chosen only
 * so the map has real terrain under it.
 *
 * Detections are placed 380 to 1,050 m from the last known point, inside the 1,500 m search radius.
 *
 * The form also carries 12 sample search segments in the shape CalTopo and SARTopo export (see
 * src/data/sample-segments.js): synthetic outlines around made-up features, so the sample shows a
 * segment mission. Every sample detection lies inside one of them.
 */
import { SAMPLE_SEGMENTS } from '../data/sample-segments.js';

export const SAMPLE = {
  form: {
    name: 'Sample search (no real person), Lynn Headwaters',
    lat: 49.3577,
    lon: -123.0244,
    radiusM: 1500,
    priorScaleM: 500,
    segments: SAMPLE_SEGMENTS,
    // Last seen 24 minutes before the start, so the map shows how far a person could have walked since.
    lastSeenHoursAgo: 0.4,
  },
  detectionsCsv: [
    'lat,lon,confidence,note',
    '49.36048,-123.02137,0.92,sample frame 0142: person-shaped shape beside the trail',
    '49.35905,-123.03102,0.81,sample frame 0187: bright colour under trees',
    '49.35536,-123.01557,0.77,sample frame 0233: possible person near the creek',
    '49.35213,-123.02647,0.68,sample frame 0301: shape on a rock slab',
    '49.36147,-123.01199,0.63,sample frame 0356: possible backpack',
    '49.35285,-123.03585,0.55,sample frame 0412: partly hidden by branches',
    '49.36561,-123.01916,0.47,sample frame 0468: low-contrast shape on a slope',
    '49.34827,-123.02357,0.41,sample frame 0519: probably a log; check',
  ].join('\n'),
};

export default SAMPLE;
