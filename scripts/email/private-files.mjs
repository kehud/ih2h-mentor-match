import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function checkPermissions(stat, kind) {
  const validType = kind === 'directory' ? stat.isDirectory() : stat.isFile();
  if (!validType || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error(`Use an owner-only private ${kind} (directories 0700, files 0600), without symlinks.`);
  }
}

export function privateDirectory(root, destination, { create = false } = {}) {
  const relative = path.relative(root, destination);
  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) {
    throw new Error('Keep Gmail automation files under the repository private/ directory.');
  }
  let current = root;
  for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    if (create) {
      try {
        fs.mkdirSync(current, { mode: 0o700 });
        syncDirectory(path.dirname(current));
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    checkPermissions(fs.lstatSync(current), 'directory');
  }
  return current;
}

export function readPrivateFile(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    checkPermissions(fs.fstatSync(fd), 'file');
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fd));
  } finally {
    fs.closeSync(fd);
  }
}

export function readPrivateJson(file) {
  try {
    return JSON.parse(readPrivateFile(file));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Publish a complete record atomically. Only one process can claim a new delivery.
export function writePrivateJson(file, value, { claim = false } = {}) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(value) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (claim) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
    syncDirectory(path.dirname(file));
    return true;
  } catch (error) {
    if (!claim || error.code !== 'EEXIST') throw error;
    return false;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
