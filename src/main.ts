#!/usr/bin/env node

export default function main(argv: string[] = process.argv.slice(2)): void {
  const [subcommand] = argv;
  if (!subcommand) {
    console.error("mission runtime bootstrap requires a subcommand");
    process.exitCode = 1;
    return;
  }

  console.log(`mission runtime bootstrap: ${subcommand}`);
}

main();
