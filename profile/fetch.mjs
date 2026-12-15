// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, "config.json"), "utf8"));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log("No GITHUB_TOKEN set: skipping the fetch. The cards will use sample data.");
  process.exit(0);
}

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "profile-cards" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(`GitHub API: ${res.status} ${JSON.stringify(body.errors ?? body)}`);
  return body.data;
}

const user = (
  await graphql(
    `query($login: String!) {
      user(login: $login) {
        createdAt
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
          contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login: config.username },
  )
).user;

// Public repos the user owns, not forks, with their language sizes.
const repos = [];
let cursor = null;
do {
  const page = (
    await graphql(
      `query($login: String!, $cursor: String) {
        user(login: $login) {
          repositories(ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { name stargazerCount languages(first: 20) { edges { size node { name } } } }
          }
        }
      }`,
      { login: config.username, cursor },
    )
  ).user.repositories;
  repos.push(...page.nodes);
  cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (cursor);

const languages = {};
for (const repo of repos)
  for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;

const cc = user.contributionsCollection;
const data = {
  fetchedAt: new Date().toISOString(),
  createdAt: user.createdAt,
  followers: user.followers.totalCount,
  commits: cc.totalCommitContributions,
  pullRequests: cc.totalPullRequestContributions,
  issues: cc.totalIssueContributions,
  allTimePullRequests: user.pullRequests.totalCount,
  allTimeIssues: user.issues.totalCount,
  repos: repos.length,
  stars: repos.reduce((n, r) => n + r.stargazerCount, 0),
  contributions: cc.contributionCalendar.totalContributions,
  calendar: cc.contributionCalendar.weeks.flatMap((w) => w.contributionDays.map((d) => [d.date, d.contributionCount])),
  languages,
};

await mkdir(join(here, "data"), { recursive: true });
await writeFile(join(here, "data", "github.json"), JSON.stringify(data, null, 2));
console.log(`Saved ${data.contributions} contributions, ${data.repos} repos, ${Object.keys(languages).length} languages.`);
