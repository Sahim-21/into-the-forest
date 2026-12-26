/** The month grid: one column per date, one row per unit under its stay type's row. No network here. */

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

  const header = [cell("Unit", { ...bold, backgroundColor: HEADER_GREY })];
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
            rowCount: rows.length,
            columnCount: days + 1,
            frozenRowCount: 1,
            frozenColumnCount: 1,
          },
        },
      },
    },
    {
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows,
        fields: "userEnteredValue,userEnteredFormat",
      },
    },
    width(0, 1, 250),
    width(1, days + 1, 90),
  ];
}
