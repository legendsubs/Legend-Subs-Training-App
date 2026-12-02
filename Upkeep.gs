/* ---------------- Upkeep: weekly backup + Activity archive ----------------
   Add this as its own file in the Apps Script editor (+ > Script, name it "Upkeep").
   Then run installUpkeep once from the editor and approve the Drive permission it asks for.

   Every Sunday night it:
     1. Saves a full copy of this spreadsheet to a Drive folder called "Training App Backups"
        and keeps only the newest BACKUP_KEEP copies (older ones go to Drive's trash).
     2. If the Activity tab is over ARCHIVE_AT rows, moves rows older than ARCHIVE_DAYS days
        into a separate "Training App – Activity Archive" spreadsheet in the same folder.
   Nothing the managers see in the app changes. */

const BACKUP_FOLDER_NAME = 'Training App Backups';
const BACKUP_KEEP = 8;            // weeks of backups to keep
const ARCHIVE_AT = 15000;         // only archive once Activity gets this big
const ARCHIVE_DAYS = 365;         // rows older than this move to the archive
const ARCHIVE_FILE_NAME = 'Training App – Activity Archive';

/* Run once from the editor. Safe to run again; it replaces its own trigger. */
function installUpkeep() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'weeklyUpkeep')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('weeklyUpkeep').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(23).create();
  const r = backupNow_();
  alert_('Weekly backup is on (Sundays around 11 PM).\n\nFirst backup saved: ' + r.name +
    '\nFolder: ' + r.folderUrl);
}

/* Runs from the Sunday trigger. Each step runs on its own so one problem can't block the other. */
function weeklyUpkeep() {
  try { backupNow_(); } catch (e) { console.error('Backup failed: ' + e); notifyOwner_('backup', e); }
  try { archiveActivity_(); } catch (e) { console.error('Activity archive failed: ' + e); notifyOwner_('Activity archive', e); }
}

/* Can also be run by hand from the editor any time. */
function backupNow() {
  const r = backupNow_();
  alert_('Backup saved: ' + r.name + '\n' + r.folderUrl);
}

function backupNow_() {
  const book = ss_();
  const folder = backupFolder_();
  const stamp = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HHmm');
  const name = book.getName() + ' – backup ' + stamp;
  DriveApp.getFileById(book.getId()).makeCopy(name, folder);

  // Keep only the newest BACKUP_KEEP backups. The archive file lives here too and is never touched.
  const backups = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName().indexOf(' – backup ') > -1) backups.push(f);
  }
  backups.sort((a, b) => b.getDateCreated() - a.getDateCreated());
  backups.slice(BACKUP_KEEP).forEach(f => f.setTrashed(true));

  return { name: name, folderUrl: folder.getUrl() };
}

function backupFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('BACKUP_FOLDER_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* folder was deleted; make a new one below */ }
  }
  const found = DriveApp.getFoldersByName(BACKUP_FOLDER_NAME);
  const folder = found.hasNext() ? found.next() : DriveApp.createFolder(BACKUP_FOLDER_NAME);
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  return folder;
}

/* Moves old Activity rows to the archive spreadsheet once the tab gets large. */
function archiveActivity_() {
  const s = ss_().getSheetByName(LOG_SHEET);
  if (!s) return { moved: 0 };
  const total = s.getLastRow() - 1;
  if (total < ARCHIVE_AT) return { moved: 0 };

  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const cutoff = Date.now() - ARCHIVE_DAYS * 24 * 60 * 60 * 1000;
    const when = s.getRange(2, 1, total, 1).getValues();
    // Rows are added in time order, so count old rows from the top.
    let n = 0;
    while (n < when.length) {
      const t = when[n][0] instanceof Date ? when[n][0].getTime() : new Date(when[n][0]).getTime();
      if (!(t < cutoff)) break;
      n++;
    }
    if (!n) return { moved: 0 };

    const rows = s.getRange(2, 1, n, LOG_HEADERS.length).getValues();
    const arch = archiveSheet_();
    arch.getRange(arch.getLastRow() + 1, 1, rows.length, LOG_HEADERS.length).setValues(rows);
    SpreadsheetApp.flush();              // make sure the copy is saved before removing anything
    s.deleteRows(2, n);
    return { moved: n };
  } finally { lock.releaseLock(); }
}

function archiveSheet_() {
  const props = PropertiesService.getScriptProperties();
  let book = null;
  const id = props.getProperty('ARCHIVE_FILE_ID');
  if (id) { try { book = SpreadsheetApp.openById(id); } catch (e) { book = null; } }
  if (!book) {
    book = SpreadsheetApp.create(ARCHIVE_FILE_NAME);
    DriveApp.getFileById(book.getId()).moveTo(backupFolder_());
    props.setProperty('ARCHIVE_FILE_ID', book.getId());
    const sh = book.getSheets()[0].setName('Activity');
    sh.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('E:E').setNumberFormat('@');
  }
  return book.getSheetByName('Activity') || book.getSheets()[0];
}

/* Emails the script owner if the Sunday job hits a problem, so a broken backup doesn't go unnoticed. */
function notifyOwner_(what, err) {
  try {
    MailApp.sendEmail(Session.getEffectiveUser().getEmail(),
      'Training App: weekly ' + what + ' failed',
      'The Sunday ' + what + ' for the Legend Subs Training App did not finish.\n\nError: ' + err +
      '\n\nOpen the Apps Script editor > Executions for details. You can run backupNow by hand to retry.');
  } catch (e) { console.error('Could not send failure email: ' + e); }
}
