/**
 * Victorian government school terms and holidays, Dec 2026 to Jan 2028.
 * Source: vic.gov.au "School term dates and holidays in Victoria".
 *
 * How to use: in Apps Script click + (Add a file) → Script, name it SchoolDates,
 * paste this in, Save, choose addSchoolDates from the dropdown and click Run.
 * Running it again won't make duplicates. It doesn't send notifications.
 */
function addSchoolDates() {
  const NOTE = 'Victorian government schools and kindergartens.';
  const items = [
    // date,        end,          title,                         category,  notes
    ['2026-12-18', '',           'Last day of Term 4',          'other',   NOTE],
    ['2026-12-19', '2027-01-27', 'Summer school holidays',      'holiday', NOTE],
    ['2027-01-28', '',           'Term 1 starts',               'other',   'Term 1 officially starts Wed 27 Jan; students start Thu 28 Jan. ' + NOTE],
    ['2027-03-25', '',           'Last day of Term 1',          'other',   NOTE],
    ['2027-03-26', '2027-04-11', 'Autumn school holidays',      'holiday', NOTE],
    ['2027-04-12', '',           'Term 2 starts',               'other',   NOTE],
    ['2027-06-25', '',           'Last day of Term 2',          'other',   NOTE],
    ['2027-06-26', '2027-07-11', 'Winter school holidays',      'holiday', NOTE],
    ['2027-07-12', '',           'Term 3 starts',               'other',   NOTE],
    ['2027-09-17', '',           'Last day of Term 3',          'other',   NOTE],
    ['2027-09-18', '2027-10-03', 'Spring school holidays',      'holiday', NOTE],
    ['2027-10-04', '',           'Term 4 starts',               'other',   NOTE],
    ['2027-12-17', '',           'Last day of Term 4',          'other',   NOTE],
    ['2027-12-18', '2028-01-27', 'Summer school holidays',      'holiday', 'Term 1 2028 starts Thu 27 Jan; students start Fri 28 Jan. ' + NOTE],
  ];
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    items.forEach(([date, end, title, category, notes]) => {
      const id = 'vic-school-' + date + '-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      upsert_(clean_({ id, date, end, title, notes, category, yearly: false, people: [], tentative: false }), 'Dad');
    });
  } finally {
    lock.releaseLock();
  }
  console.log('Added ' + items.length + ' school dates.');
}
