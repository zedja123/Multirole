"""Answers like Discord's "who am I" for the tokens of the test."""
import http.server
import sys

BOTS = {"good.tok-en_1": "1523725249252687953", "good.tok-en_2": "1523725249252687953", "other": "42"}


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        bot = BOTS.get(self.headers.get("Authorization", "").removeprefix("Bot "))
        self.send_response(200 if bot else 401)
        self.end_headers()
        self.wfile.write(f'{{"id":"{bot}","name":"x"}}'.encode())

    def log_message(self, *args):
        pass


http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
