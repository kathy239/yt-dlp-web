// Create or update an admin account in the git-ignored users file.
//
//   npm run set-password -- <username>            (asks for the password)
//   ADMIN_PASSWORD=... npm run set-password -- <username>
import readline from "node:readline";
import { Writable } from "node:stream";
import { saveUser, USERS_FILE } from "../server/auth.js";

const username = process.argv[2];
if (!username || !/^[\w.@-]{1,64}$/.test(username)) {
  console.error("Usage: npm run set-password -- <username>   (letters, digits, . _ @ -)");
  process.exit(1);
}

async function ask(prompt: string): Promise<string> {
  let muted = false;
  const out = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output: out, terminal: true });
  process.stdout.write(prompt);
  muted = true;
  const answer = await new Promise<string>((resolve) => rl.question("", resolve));
  rl.close();
  process.stdout.write("\n");
  return answer;
}

const password = process.env.ADMIN_PASSWORD ?? (await ask("New password: "));
if (!process.env.ADMIN_PASSWORD && password !== (await ask("Repeat it: "))) {
  console.error("Passwords don't match.");
  process.exit(1);
}
if (!password) {
  console.error("Password can't be empty.");
  process.exit(1);
}
if (password.length < 12) console.warn("⚠ Short password. Use 12+ characters on a public server.");

saveUser(username, password);
console.log(`✓ Saved '${username}' to ${USERS_FILE}`);
