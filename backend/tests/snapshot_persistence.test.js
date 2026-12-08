const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CollectorServer } = require('../src/collector/server');

for (const hasSnapshot of [true, false]) {
    test(`starts with no live data with ${hasSnapshot ? 'a legacy snapshot' : 'only a legacy event log'}`, (t) => {
        const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-monitor-cache-'));
        t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
        const oldEvent = {
            roomId: 'old_room', eventType: 'CORE_METRICS',
            timestampIso: '2026-11-26T04:00:00.000Z', gmv_amount_yuan: 9527.36
        };
        fs.writeFileSync(path.join(dataDir, 'stream_events.jsonl'), JSON.stringify(oldEvent) + '\n');
        if (hasSnapshot) {
            fs.writeFileSync(path.join(dataDir, 'room_snapshots.json'), JSON.stringify({
                rooms: [{ roomId: 'old_room', latestMetrics: { gmv_amount_yuan: 9527.36 } }]
            }));
        }
        const server = new CollectorServer({ dataDir });
        assert.deepEqual(server.calculator.getDashboardSnapshot().rooms, []);
    });
}
