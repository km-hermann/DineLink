const http = require('http');

// Point this to your server's IP and Port
const options = {
  host: 'localhost',
  port: 3000,
  timeout: 2000
};

setInterval(() => {
  const request = http.get(options, (res) => {
    if (res.statusCode === 200) {
      console.log("DineLink is Healthy ✅");
    }
  });

  request.on('error', (err) => {
    console.error("ALERT: DineLink is DOWN! ❌");
    // You could trigger a Windows notification or an email here
  });

  request.end();
}, 60000); // Checks every 60 seconds