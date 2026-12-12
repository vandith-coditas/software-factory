const http = require('node:http');
const { add } = require('./math');
http.createServer((req, res) => { res.end(String(add(1, 2))); }).listen(process.env.PORT || 3000);
