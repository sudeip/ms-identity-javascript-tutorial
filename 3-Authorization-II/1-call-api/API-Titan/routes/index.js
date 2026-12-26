const express = require('express');

const data = require('../controllers/data');

const router = express.Router();

router.get('/data', data.getData);
router.get('/me', data.getMe);

module.exports = router;
