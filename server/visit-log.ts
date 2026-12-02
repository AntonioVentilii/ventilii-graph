import { appendFile, readFile } from 'node:fs/promises';
import {
	MAILTO_TARGET,
	VISIT_EVENT_KINDS,
	VISIT_EVENT_LIMITS,
	type VisitEvent,
	type VisitEventKind
} from '../src/lib/types/visit-event.types.ts';

/**
 * The visit pages' event log: one JSON line per event in a file on the Fly
 * volume (`/data`), read with `fly ssh console`. It stores what the page
 * sends and the time, never the caller's IP or user agent. A daily cap keeps
 * a misbehaving client from filling the volume.
 */

const SESSION_PATTERN = /^[A-Za-z0-9-]+$/;

// A path on the site (`/ask/?mode=fit`) or the email link.
const validTarget = (target: string): boolean =>
	target.length <= VISIT_EVENT_LIMITS.target &&
	(target === MAILTO_TARGET || (target.startsWith('/') && !target.startsWith('//')));

const validSession = (session: unknown): session is string =>
	typeof session === 'string' &&
	session.length <= VISIT_EVENT_LIMITS.session &&
	SESSION_PATTERN.test(session);

const validSeconds = (seconds: unknown): seconds is number =>
	typeof seconds === 'number' &&
	Number.isInteger(seconds) &&
	seconds >= 0 &&
	seconds <= VISIT_EVENT_LIMITS.seconds;

// The field each kind carries besides slug and session, or undefined when it
// is missing or malformed.
const kindFields = ({
	kind,
	target,
	seconds
}: {
	kind: VisitEventKind;
	target: unknown;
	seconds: unknown;
}): Pick<VisitEvent, 'kind' | 'target' | 'seconds'> | undefined => {
	switch (kind) {
		case 'open':
			return { kind };
		case 'click':
			return typeof target === 'string' && validTarget(target) ? { kind, target } : undefined;
		case 'leave':
			return validSeconds(seconds) ? { kind, seconds } : undefined;
	}
};

/** The event in `body`, or undefined when any field is unknown, malformed or out of bounds. */
export const parseVisitEvent = ({
	body,
	slugs
}: {
	body: unknown;
	slugs: readonly string[];
}): VisitEvent | undefined => {
	if (typeof body !== 'object' || body === null) {
		return undefined;
	}
	const { slug, session, kind, target, seconds } = body as Record<string, unknown>;
	const knownSlug = slugs.find((s) => s === slug);
	const knownKind = VISIT_EVENT_KINDS.find((k) => k === kind);
	if (!knownSlug || !knownKind || !validSession(session)) {
		return undefined;
	}
	const fields = kindFields({ kind: knownKind, target, seconds });
	return fields ? { slug: knownSlug, session, ...fields } : undefined;
};

// How many events `file` already holds for `day` (YYYY-MM-DD): every line
// starts with its own timestamp. A missing or unreadable file holds none.
const countDay = async ({ file, day }: { file: string; day: string }): Promise<number> => {
	try {
		const prefix = `{"ts":"${day}`;
		return (await readFile(file, 'utf8')).split('\n').filter((l) => l.startsWith(prefix)).length;
	} catch {
		return 0;
	}
};

/**
 * Appends events to `file`, at most `maxPerDay` per UTC day; the rest are
 * dropped. The day's count starts from the lines already in the file, so a
 * restart does not reset the cap.
 */
export const createVisitLog = ({
	file,
	maxPerDay,
	now = () => new Date()
}: {
	file: string;
	maxPerDay: number;
	now?: () => Date;
}) => {
	let day = '';
	let count = 0;
	let counted: Promise<void> = Promise.resolve();
	let warned = false;

	return {
		record: async (event: VisitEvent): Promise<boolean> => {
			const at = now();
			const today = at.toISOString().slice(0, 10);
			if (today !== day) {
				day = today;
				count = 0;
				// Added to, not assigned: events accepted while the file is read still count.
				counted = countDay({ file, day: today }).then((existing) => {
					count += existing;
				});
			}
			await counted;
			if (count >= maxPerDay) {
				return false;
			}
			count += 1;
			const line = JSON.stringify({ ts: at.toISOString(), ...event });
			// Also in the log stream, so a visit shows up live in `fly logs`.
			console.log(JSON.stringify({ event: 'visit', ...JSON.parse(line) }));
			try {
				await appendFile(file, `${line}\n`, 'utf8');
				return true;
			} catch (err: unknown) {
				if (!warned) {
					warned = true;
					console.error(
						JSON.stringify({
							event: 'visit_log_unwritable',
							file,
							message: err instanceof Error ? err.message : String(err)
						})
					);
				}
				return false;
			}
		}
	};
};
