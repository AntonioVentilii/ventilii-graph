import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVisitLog, parseVisitEvent } from './visit-log.ts';

const slugs = ['abc123'];
const base = { slug: 'abc123', session: 'v-lx2-ab12cd' };

describe('parseVisitEvent', () => {
	it('accepts an open, a click on a site path or the email, and a leave', () => {
		expect(parseVisitEvent({ body: { ...base, kind: 'open' }, slugs })).toEqual({
			...base,
			kind: 'open'
		});
		expect(
			parseVisitEvent({ body: { ...base, kind: 'click', target: '/ask/?mode=fit' }, slugs })
		).toEqual({ ...base, kind: 'click', target: '/ask/?mode=fit' });
		expect(parseVisitEvent({ body: { ...base, kind: 'click', target: 'mailto' }, slugs })).toEqual({
			...base,
			kind: 'click',
			target: 'mailto'
		});
		expect(parseVisitEvent({ body: { ...base, kind: 'leave', seconds: 42 }, slugs })).toEqual({
			...base,
			kind: 'leave',
			seconds: 42
		});
	});

	it('keeps only the known fields', () => {
		expect(
			parseVisitEvent({ body: { ...base, kind: 'open', ip: '1.2.3.4', ua: 'x' }, slugs })
		).toEqual({ ...base, kind: 'open' });
	});

	it.each<{ name: string; body: unknown }>([
		{ name: 'an unknown slug', body: { ...base, slug: 'nope', kind: 'open' } },
		{ name: 'an unknown kind', body: { ...base, kind: 'scroll' } },
		{ name: 'a session with odd characters', body: { ...base, session: 'a b', kind: 'open' } },
		{ name: 'a session too long', body: { ...base, session: 'a'.repeat(41), kind: 'open' } },
		{ name: 'a click without a target', body: { ...base, kind: 'click' } },
		{
			name: 'a click to another site',
			body: { ...base, kind: 'click', target: 'https://evil.example' }
		},
		{
			name: 'a protocol-relative target',
			body: { ...base, kind: 'click', target: '//evil.example' }
		},
		{ name: 'a target too long', body: { ...base, kind: 'click', target: `/${'a'.repeat(200)}` } },
		{ name: 'a leave with fractional seconds', body: { ...base, kind: 'leave', seconds: 1.5 } },
		{ name: 'a leave with negative seconds', body: { ...base, kind: 'leave', seconds: -1 } },
		{ name: 'a leave longer than a day', body: { ...base, kind: 'leave', seconds: 86_401 } },
		{ name: 'a body that is not an object', body: 'open' }
	])('refuses $name', ({ body }) => {
		expect(parseVisitEvent({ body, slugs })).toBeUndefined();
	});
});

describe('createVisitLog', () => {
	let dir: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'visit-log-'));
		vi.spyOn(console, 'log').mockImplementation(() => undefined);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await rm(dir, { recursive: true, force: true });
	});

	it('appends one JSON line per event, with the time and nothing else added', async () => {
		const file = join(dir, 'visits.jsonl');
		const log = createVisitLog({
			file,
			maxPerDay: 10,
			now: () => new Date('2026-12-02T10:00:00Z')
		});
		await log.record({ ...base, kind: 'open' });
		await log.record({ ...base, kind: 'leave', seconds: 30 });
		const lines = (await readFile(file, 'utf8'))
			.trim()
			.split('\n')
			.map((l) => JSON.parse(l));

		expect(lines).toEqual([
			{ ts: '2026-12-02T10:00:00.000Z', ...base, kind: 'open' },
			{ ts: '2026-12-02T10:00:00.000Z', ...base, kind: 'leave', seconds: 30 }
		]);
	});

	it('drops events past the daily cap and starts again the next day', async () => {
		const file = join(dir, 'visits.jsonl');
		let at = new Date('2026-12-02T10:00:00Z');
		const log = createVisitLog({ file, maxPerDay: 2, now: () => at });

		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeTruthy();
		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeTruthy();
		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeFalsy();

		at = new Date('2026-12-03T00:00:01Z');

		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeTruthy();
		expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(3);
	});

	it('counts the lines already in the file, so a restart keeps the cap', async () => {
		const file = join(dir, 'visits.jsonl');
		const now = () => new Date('2026-12-02T10:00:00Z');
		const before = createVisitLog({ file, maxPerDay: 2, now });
		await before.record({ ...base, kind: 'open' });
		await before.record({ ...base, kind: 'open' });
		const after = createVisitLog({ file, maxPerDay: 2, now });

		await expect(after.record({ ...base, kind: 'open' })).resolves.toBeFalsy();
	});

	it('logs once and keeps serving when the file cannot be written', async () => {
		const log = createVisitLog({ file: join(dir, 'missing', 'visits.jsonl'), maxPerDay: 10 });

		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeFalsy();
		await expect(log.record({ ...base, kind: 'open' })).resolves.toBeFalsy();
		expect(console.error).toHaveBeenCalledOnce();
	});
});
