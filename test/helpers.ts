export interface RecordedCall {
	url: string;
	method: string;
	headers: Headers;
	body: string | undefined;
}

type Responder = (call: RecordedCall) => Response | Promise<Response>;

/** Sırayla yanıt veren sahte fetch. Her çağrıyı kaydeder. */
export function fakeFetch(...responders: Responder[]) {
	const calls: RecordedCall[] = [];
	const fn = async (input: string, init?: RequestInit): Promise<Response> => {
		const call: RecordedCall = {
			url: input,
			method: init?.method ?? 'GET',
			headers: new Headers(init?.headers),
			body: init?.body === undefined || init.body === null ? undefined : String(init.body),
		};
		calls.push(call);
		const responder = responders[calls.length - 1];
		if (!responder) throw new Error(`Beklenmeyen fetch çağrısı #${calls.length}: ${call.method} ${call.url}`);
		return responder(call);
	};
	return { fn, calls };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** DurableObjectStorage'ın async KV alt kümesini Map ile taklit eder. */
export class MapStorage {
	readonly map = new Map<string, unknown>();
	async get<T>(key: string): Promise<T | undefined> {
		return structuredClone(this.map.get(key)) as T | undefined;
	}
	async put<T>(key: string, value: T): Promise<void> {
		this.map.set(key, structuredClone(value));
	}
	async delete(key: string): Promise<boolean> {
		return this.map.delete(key);
	}
}

/** Gerçekten beklemeyen, istenen süreleri kaydeden ve saati ileri saran sleep. */
export function fakeClock(start = 1_700_000_000_000) {
	let now = start;
	const sleeps: number[] = [];
	return {
		now: () => now,
		advance: (ms: number) => {
			now += ms;
		},
		sleep: async (ms: number) => {
			sleeps.push(ms);
			now += ms;
		},
		sleeps,
	};
}
