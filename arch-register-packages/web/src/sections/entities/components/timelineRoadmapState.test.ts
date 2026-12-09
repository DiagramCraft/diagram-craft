import { describe, expect, it } from 'vitest';
import type { TimelineViewData } from '@arch-register/api-types/entityContract';
import { buildTimelineRange } from '../../../components/timeline/timelineUtils';
import { buildTimelineHorizonBands, collectTimelineEventDates } from './timelineRoadmapState';
import { TL_COL_W } from './timelineViewTypes';

describe('timeline roadmap state', () => {
  it('builds continuous Historical, Now, Next, and Later quarter bands', () => {
    const today = new Date(2026, 7, 11);
    const range = buildTimelineRange({
      today,
      dates: [new Date(2026, 3, 1), new Date(2027, 0, 1)],
      zoom: 'quarter',
      columnWidths: TL_COL_W
    });
    const bands = buildTimelineHorizonBands(today, range);

    expect(bands.map(band => band.id)).toEqual(['historical', 'now', 'next', 'later']);
    expect(bands.map(band => band.label)).toEqual(['Historical', 'Now', 'Next', 'Later']);
    expect(bands[1]?.start).toEqual(new Date('2026-07-01T00:00:00'));
    expect(bands[2]?.start).toEqual(new Date('2026-10-01T00:00:00'));
    expect(bands[3]?.start).toEqual(new Date('2027-01-01T00:00:00'));
    expect(bands.map(band => band.left)).toEqual(
      [0, 2, 3, 4].map(index => index * TL_COL_W.quarter)
    );
    expect(bands.map(band => band.left + band.width)).toEqual([
      bands[1]?.left,
      bands[2]?.left,
      bands[3]?.left,
      range.totalWidth
    ]);
  });

  it('collects entity history, planned change, milestone, and project dates', () => {
    const timelineData = {
      entity: {
        versions: [{ id: 'version', created_at: '2025-02-01T00:00:00Z' }],
        projectChanges: [
          {
            changeCase: {
              target_date: '2026-10-01',
              created_at: '2025-03-01T00:00:00Z'
            }
          }
        ]
      }
    } as unknown as Record<string, TimelineViewData>;

    const dates = collectTimelineEventDates(
      timelineData,
      [{ target_date: '2027-01-15' }] as never,
      [{ start_date: '2025-04-01', target_date: '2027-04-01' }] as never
    );

    expect(
      dates.map(date =>
        [date.getFullYear(), date.getMonth() + 1, date.getDate()]
          .map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, '0')))
          .join('-')
      )
    ).toEqual(['2025-02-01', '2026-10-01', '2027-01-15', '2025-04-01', '2027-04-01']);
  });
});
