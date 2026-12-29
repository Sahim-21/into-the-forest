/**
 * Goes in the OWNER spreadsheet (Extensions > Apps Script). It tells the app that someone edited the sheet, so that a
 * name an agent types turns yellow in both sheets within seconds.
 *
 * Set up once:
 *   1. Paste this file over what is there and save.
 *   2. Project Settings (the cog) > Script Properties: add SHEET_HOOK_SECRET with the same value as in Vercel.
 *      Everyone who can edit the sheet can see it, so use a new value that is used nowhere else.
 *   3. Choose "install" next to Run, press Run, and allow what Google asks.
 */
const APP_URL = "https://into-the-forest-delta.vercel.app/api/sheets/changed";

function install() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("sheetEdited")
    .forSpreadsheet(SpreadsheetApp.getActive())
    .onEdit()
    .create();
}

function sheetEdited(e) {
  const secret =
    PropertiesService.getScriptProperties().getProperty("SHEET_HOOK_SECRET");
  UrlFetchApp.fetch(APP_URL, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + secret },
    payload: JSON.stringify({ tab: e.range.getSheet().getName() }),
    muteHttpExceptions: true,
  });
}
