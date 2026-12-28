/**
 * The month grid: a banner, then the date row (one column per date), then one row per unit under its stay type's row.
 * No network here.
 */

export interface Unit {
  label: string;
  category: string;
}

/**
 * What column A calls a unit. A stay type with a single unit of the same name would read as the same line twice, so
 * that unit is shown as "Unit 1" under its stay type's row.
 */
export const rowLabel = (label: string, category: string) =>
  label === category ? "Unit 1" : label;

export const YELLOW = { red: 1, green: 1, blue: 0 };
const HEADER_GREY = { red: 0.85, green: 0.85, blue: 0.85 };
const CATEGORY_GREY = { red: 0.93, green: 0.93, blue: 0.93 };

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** month is 1 to 12. */
export const tabTitle = (year: number, month: number) =>
  `${MONTHS[month - 1]} ${year}`;

/** A month tab's place in time (2027 January is 202701). 0 for any other tab. */
export function monthOf(title: string): number {
  const [name, year] = title.split(" ");
  const month = MONTHS.indexOf(name) + 1;
  return month && /^\d{4}$/.test(year ?? "") ? Number(year) * 100 + month : 0;
}

export const BANNER_TEXT = "For booking confirmation,\nCall 9686087040";
export const BANNER_ROWS = 3;
const DATE_LABEL = "Date";
/** Tabs made before the banner called the corner "Unit". */
const OLD_DATE_LABEL = "Unit";

/** The row holding the dates, found by its corner label so that tabs with and without the banner both work. */
export const headerRowOf = (values: readonly string[][]) =>
  values.find((row) => row[0] === DATE_LABEL || row[0] === OLD_DATE_LABEL);

/**
 * The yellow banner across the top rows. The text is in the first column, which stays on screen while scrolling, so
 * the number shows on a narrow screen too. The rest is a second block because a merge may not cross a frozen column.
 */
function bannerRequests(sheetId: number, columns: number): object[] {
  const format = {
    backgroundColor: YELLOW,
    textFormat: { bold: true, fontSize: 12 },
    horizontalAlignment: "CENTER",
    verticalAlignment: "MIDDLE",
    wrapStrategy: "WRAP",
  };
  const merge = (from: number, to: number) => ({
    mergeCells: {
      range: {
        sheetId,
        startRowIndex: 0,
        endRowIndex: BANNER_ROWS,
        startColumnIndex: from,
        endColumnIndex: to,
      },
      mergeType: "MERGE_ALL",
    },
  });
  return [
    {
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows: Array.from({ length: BANNER_ROWS }, (_, r) => ({
          values: Array.from({ length: columns }, (_, c) => ({
            ...(r === 0 &&
              c === 0 && {
                userEnteredValue: { stringValue: BANNER_TEXT },
              }),
            userEnteredFormat: format,
          })),
        })),
        fields: "userEnteredValue,userEnteredFormat",
      },
    },
    merge(0, 1),
    merge(1, columns),
  ];
}

/**
 * For a tab made before the banner: inserts its rows at the top, which moves every cell down as it is, and renames the
 * corner. A tab with the banner has no date row first, so this is empty for it and running it twice changes nothing.
 */
export function addBannerRequests(
  sheetId: number,
  values: readonly string[][],
): object[] {
  if (!values.length || headerRowOf(values) !== values[0]) return [];
  return [
    {
      insertDimension: {
        range: {
          sheetId,
          dimension: "ROWS",
          startIndex: 0,
          endIndex: BANNER_ROWS,
        },
        inheritFromBefore: false,
      },
    },
    ...bannerRequests(sheetId, values[0].length),
    {
      updateCells: {
        start: { sheetId, rowIndex: BANNER_ROWS, columnIndex: 0 },
        rows: [{ values: [{ userEnteredValue: { stringValue: DATE_LABEL } }] }],
        // the value only: the cell keeps its look
        fields: "userEnteredValue",
      },
    },
    {
      updateSheetProperties: {
        properties: {
          sheetId,
          gridProperties: { frozenRowCount: BANNER_ROWS + 1 },
        },
        fields: "gridProperties.frozenRowCount",
      },
    },
  ];
}

export const dateLabel = (isoDate: string) =>
  `${Number(isoDate.slice(8, 10))} ${MONTHS[Number(isoDate.slice(5, 7)) - 1].slice(0, 3)}`;

/**
 * The days a stay occupies, by the same rule the database uses against double booking: from check-in up to but not
 * including check-out, and a same-day stay still occupies that day.
 */
export function occupiedDays(checkIn: string, checkOut: string): string[] {
  const day = 86_400_000;
  const from = Date.parse(`${checkIn}T00:00:00Z`);
  const to = Math.max(Date.parse(`${checkOut}T00:00:00Z`), from + day);
  const out: string[] = [];
  for (let t = from; t < to; t += day) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** One request list that makes a whole tab, so a tab is never left half built. */
export function monthTabRequests(
  year: number,
  month: number,
  units: Unit[],
  /** Where the tab goes among the tabs, from 0. */
  index?: number,
): object[] {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // the same id for the same month: two people creating it at once cannot make two
  const sheetId = year * 100 + month;
  const cell = (text: string, format: object = {}) => ({
    userEnteredValue: { stringValue: text },
    userEnteredFormat: format,
  });
  const bold = { textFormat: { bold: true } };

  const header = [cell(DATE_LABEL, { ...bold, backgroundColor: HEADER_GREY })];
  for (let d = 1; d <= days; d++) {
    header.push(
      cell(`${d} ${MONTHS[month - 1].slice(0, 3)}`, {
        ...bold,
        backgroundColor: HEADER_GREY,
        horizontalAlignment: "CENTER",
      }),
    );
  }
  const rows: { values: object[] }[] = [{ values: header }];
  let category = "";
  for (const unit of units) {
    if (unit.category !== category) {
      category = unit.category;
      const band = { ...bold, backgroundColor: CATEGORY_GREY };
      rows.push({
        values: [
          cell(category, band),
          ...Array.from({ length: days }, () => cell("", band)),
        ],
      });
    }
    rows.push({
      values: [
        cell(rowLabel(unit.label, unit.category), {
          padding: { left: 24, right: 3 },
        }),
      ],
    });
  }

  const width = (from: number, to: number, pixelSize: number) => ({
    updateDimensionProperties: {
      range: { sheetId, dimension: "COLUMNS", startIndex: from, endIndex: to },
      properties: { pixelSize },
      fields: "pixelSize",
    },
  });
  return [
    {
      addSheet: {
        properties: {
          sheetId,
          title: tabTitle(year, month),
          index,
          gridProperties: {
            rowCount: BANNER_ROWS + rows.length,
            columnCount: days + 1,
            frozenRowCount: BANNER_ROWS + 1,
            frozenColumnCount: 1,
          },
        },
      },
    },
    {
      updateCells: {
        start: { sheetId, rowIndex: BANNER_ROWS, columnIndex: 0 },
        rows,
        fields: "userEnteredValue,userEnteredFormat",
      },
    },
    ...bannerRequests(sheetId, days + 1),
    width(0, 1, 250),
    width(1, days + 1, 90),
  ];
}
