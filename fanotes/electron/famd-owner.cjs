'use strict'

// Whose `X.famd` is, for the files on the disk: famdOwners.mjs (shared with the web app) with the desktop's own reader.
const { createHash } = require('node:crypto')
const { parseFamd, stripFamdPayload } = require('./famd.cjs')
const owners = require('./famdOwners.mjs')

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

module.exports = {
  createFamdOwners: (files) => owners.createFamdOwners({ parseFamd, stripFamdPayload, sha256, ...files }),
  famdRefusal: owners.famdRefusal,
}
