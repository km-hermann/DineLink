const WebSocket = require('ws');

const URL = 'ws://localhost:3000';
const MAX_CLIENTS = 50; 

console.log(`🚀 Starting RAW WebSocket stress test on ${MAX_CLIENTS} clients...`);

for (let i = 0; i < MAX_CLIENTS; i++) {
    const ws = new WebSocket(URL);

    ws.on('open', () => {
        // Send a simulated order every 500ms
        setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                    type: 'NEW_ORDER',
                    table: i,
                    items: ['Coffee', 'Cake'],
                    time: new Date().toISOString()
                }));
            }
        }, 500);
    });

    ws.on('error', (err) => {
        console.error(`Client ${i} Error: ${err.message}`);
    });
}