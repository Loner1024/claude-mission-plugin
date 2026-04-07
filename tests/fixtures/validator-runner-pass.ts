const chunks: Buffer[] = [];

for await (const chunk of process.stdin) {
  chunks.push(Buffer.from(chunk));
}

const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));

if (!payload || typeof payload.prompt !== "string") {
  throw new Error("missing validator input");
}

process.stdout.write(
  `${JSON.stringify({
    verdict: "pass",
    summary: "validator runner fixture passed",
    findings: [],
  })}\n`
);
