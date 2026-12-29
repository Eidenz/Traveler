// 017_repair_document_names.js
// Repairs document names stored while non-ASCII upload file names were being
// mis-decoded ("RÃ©servation hÃ´tel.pdf" instead of "Réservation hôtel.pdf").
// The upload path is fixed (utils/fileUpload.js); this fixes what is already
// in the table.
//
// Deliberately conservative: a name is rewritten only when it is unmistakably
// UTF-8 read as latin1 — all characters single-byte, at least one above
// ASCII, and the bytes decode as valid UTF-8. Anything else is left exactly
// as it is. Only the display name changes; files on disk are stored under
// server-generated names and are not touched. Link documents (whose name came
// from JSON, never from a multipart header) are skipped.

const repairName = (name) => {
  if (typeof name !== 'string' || !/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) {
    return name;
  }
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\ufffd') ? name : decoded;
};

function up(db) {
  const rows = db.prepare("SELECT id, file_name FROM documents WHERE file_type != 'link'").all();
  const update = db.prepare('UPDATE documents SET file_name = ? WHERE id = ?');
  let repaired = 0;
  for (const row of rows) {
    const fixed = repairName(row.file_name);
    if (fixed !== row.file_name) {
      update.run(fixed, row.id);
      repaired++;
    }
  }
  if (repaired > 0) {
    console.log(`Repaired ${repaired} document name(s) with mis-decoded characters`);
  }
}

module.exports = { up, repairName };
