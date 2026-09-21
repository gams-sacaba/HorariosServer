import { Request, Response, NextFunction } from 'express';
import logger from '../logger/logger';

const errorHandler = (err: Error, req: Request, res: Response, next: NextFunction) => {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    logger.error(`IP: ${ip} | ${req.method} ${req.route?.path || '[sin ruta]'} - ${err.name}`);
    console.error(err);
    res.status(500).json({ error: 'Ocurrió un error interno' });
};

export default errorHandler;
