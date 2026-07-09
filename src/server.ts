import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import importRoutes from './routes/import.routes';

const app = express();
app.use(cors());
app.use(express.json());
app.use('/api', importRoutes);

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));