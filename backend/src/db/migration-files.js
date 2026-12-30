'use strict';
const fs = require('node:fs');
const path = require('node:path');
const MIG_DIR = path.join(__dirname, 'migrations');

function migrationFiles() {
  return fs.readdirSync(MIG_DIR).filter(file => file.endsWith('.postgres.sql')).sort();
}

function fileVersion(file) {
  return file.slice(0, -'.postgres.sql'.length);
}

module.exports = { MIG_DIR, migrationFiles, fileVersion };
