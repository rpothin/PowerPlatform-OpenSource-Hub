# Website

This website is built using [Docusaurus 2](https://docusaurus.io/), a modern static website generator.

### Homepage momentum

The stars-plus-watchers change compares popularity scores only for repositories
present in both the current catalog and the snapshot. Added and removed
repository counts are shown separately and do not contribute to the change.
Matching uses the exact, case-sensitive `fullName` (`owner/repository`) in
each file; renames, transfers, or casing changes therefore count as a removal
and an addition rather than being linked as the same repository.

The snapshot date is displayed in UTC. The metric is hidden when its timestamp
is missing or invalid, and replaced by a stale notice after eight days. Freshness
is checked against the viewer's clock and refreshed while the page is open;
timestamps more than five minutes in the future are treated as unavailable.

### Installation

```
$ yarn
```

### Local Development

```
$ yarn start
```

This command starts a local development server and opens up a browser window. Most changes are reflected live without having to restart the server.

### Build

```
$ yarn build
```

This command generates static content into the `build` directory and can be served using any static contents hosting service.

### Deployment

Using SSH:

```
$ USE_SSH=true yarn deploy
```

Not using SSH:

```
$ GIT_USER=<Your GitHub username> yarn deploy
```

If you are using GitHub pages for hosting, this command is a convenient way to build the website and push to the `gh-pages` branch.
