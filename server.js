require('dotenv').config();
const path = require('path');
const express = require('express');
const apiApp = require('./api/index');

const app = express();
app.use(apiApp);
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Vellora Semijoias (Neon Free) rodando em http://localhost:${PORT}`);
  console.log(`Painel da loja: http://localhost:${PORT}/admin.html`);
});
