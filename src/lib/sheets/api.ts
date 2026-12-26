/** The three Sheets API calls the sync needs. An interface, so tests can put a stand-in in its place. */
import { getAccessToken } from "./auth";

export interface SheetsApi {
  tabs(spreadsheetId: string): Promise<{ sheetId: number; title: string }[]>;
  values(spreadsheetId: string, tabTitle: string): Promise<string[][]>;
  batchUpdate(spreadsheetId: string, requests: object[]): Promise<void>;
}

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${path}`,
    {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${await getAccessToken()}`,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(
      `Sheets API error ${res.status}: ${err.error?.message ?? res.statusText}`,
    );
  }
  return (await res.json()) as T;
}

export const googleSheets: SheetsApi = {
  async tabs(id) {
    const r = await call<{
      sheets: { properties: { sheetId: number; title: string } }[];
    }>(`${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title)`);
    return r.sheets.map((s) => s.properties);
  },
  async values(id, title) {
    const r = await call<{ values?: string[][] }>(
      `${encodeURIComponent(id)}/values/${encodeURIComponent(`'${title}'`)}`,
    );
    return r.values ?? [];
  },
  async batchUpdate(id, requests) {
    await call(`${encodeURIComponent(id)}:batchUpdate`, { requests });
  },
};
