import * as React from 'react';
import { useEffect, useState } from 'react';
import Link from '@docusaurus/Link';
import { useHistory } from '@docusaurus/router';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import type { Repository } from '../types/repository';
import type { SnapshotEntry, SnapshotMetadata } from '../utils/statsUtils';
import {
  computeTotalRepos,
  computeActiveRepos,
  computeContributionOpportunities,
  computeTotalStars,
  computeMomentum,
} from '../utils/statsUtils';
import { getMomentumPresentation } from '../utils/momentumPresentation';
import styles from './index.module.css';
import repoData from '../../../Data/GitHubRepositoriesDetails.json';
import snapshotData from '../../../Data/GitHubRepositoriesPopularityScoresSnapshot.json';
import snapshotMetadata from '../../../Data/GitHubRepositoriesPopularityScoresSnapshotMetadata.json';

const data = repoData as Repository[];
const snapshot = snapshotData as SnapshotEntry[];
const metadata = (snapshotMetadata as SnapshotMetadata)._snapshotTakenAt
  ? (snapshotMetadata as SnapshotMetadata)
  : null;

// Reference date from first repo's _generatedAt field (build-time reference)
const rawGeneratedAt = data.length > 0 ? data[0]._generatedAt : undefined;
const parsedReferenceDate = rawGeneratedAt ? new Date(rawGeneratedAt) : new Date();
const referenceDate = Number.isNaN(parsedReferenceDate.getTime()) ? new Date() : parsedReferenceDate;

const totalRepos = computeTotalRepos(data);
const activeRepos = computeActiveRepos(data, referenceDate);
const contributions = computeContributionOpportunities(data);
const totalStars = computeTotalStars(data);
const momentum = computeMomentum(data, snapshot, metadata);

const numberFormatter = new Intl.NumberFormat('en-US');

const galleryParams = [
  'q', 'sort', 'topics', 'languages', 'licenses', 'owners',
  'categories', 'focusAreas', 'audiences', 'goodFirstIssue', 'helpWantedIssue', 'codeOfConduct',
];

interface StatCardProps {
  emoji: string;
  value: string;
  label: string;
  detail?: string;
}

function StatCard({ emoji, value, label, detail }: StatCardProps): React.JSX.Element {
  return (
    <div className={styles.statCard}>
      <div className={styles.statIcon}>{emoji}</div>
      <div className={styles.statValue}>{value}</div>
      <div className={styles.statLabel}>{label}</div>
      {detail && <div className={styles.statDetail}>{detail}</div>}
    </div>
  );
}

interface PersonaCardProps {
  emoji: string;
  title: string;
  description: string;
  variant: 'maintainer' | 'contributor' | 'user';
  actionLabel: string;
  actionHref: string;
}

function PersonaCard({ emoji, title, description, variant, actionLabel, actionHref }: PersonaCardProps): React.JSX.Element {
  return (
    <div className={styles.personaCard}>
      <div className={`${styles.personaIconWrap} ${styles[`personaIconWrap--${variant}`]}`}>{emoji}</div>
      <div className={styles.personaTitle}>{title}</div>
      <p className={styles.personaDescription}>{description}</p>
      <Link to={actionHref} className={styles.personaAction}>{actionLabel} →</Link>
    </div>
  );
}

export default function LandingPage(): React.JSX.Element {
  const history = useHistory();
  const galleryUrl = useBaseUrl('/gallery');
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const updateTime = () => setNow(new Date());
    updateTime();
    const timer = window.setInterval(updateTime, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const momentumPresentation = getMomentumPresentation(momentum, now);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const hasGalleryParams = galleryParams.some(p => params.has(p));
    if (hasGalleryParams) {
      history.replace(galleryUrl + window.location.search);
    }
  }, []);

  return (
    <Layout
      title="Power Platform Open-Source Hub"
      description="Discover, contribute to, and maintain open-source projects for Microsoft Power Platform and Copilot Studio. Track hundreds of community repositories updated continuously from GitHub."
    >
      <header className={styles.heroBanner}>
        <div className="container">
          <Heading as="h1" className={styles.heroTitle}>
            Power Platform Open-Source Hub
          </Heading>
          <p className={styles.heroSubtitle}>
            Discover, contribute to, and maintain open-source projects for Microsoft Power Platform and Copilot Studio.
          </p>
          <div className={styles.ctaSection}>
            <Link to="/gallery" className="button button--primary button--lg">
              Explore the Gallery →
            </Link>
            <Link
              to="/docs/category/repository-onboarding"
              className={`button button--secondary button--lg ${styles.ctaSecondary}`}
            >
              Add a Project
            </Link>
          </div>
        </div>
      </header>

      <main>
        <div className="container">
          <section className={styles.personasSection}>
            <Heading as="h2" className={styles.personasSectionTitle}>Who is this for?</Heading>
            <p className={styles.personasSectionSubtitle}>
              The hub serves every role in the Power Platform open-source community.
            </p>
            <div className={styles.personaGrid}>
              <PersonaCard
                emoji="🛠️"
                title="Maintainers"
                description="You own or are a core contributor to an open-source Power Platform project. Get your project listed, grow your community, and track your ecosystem momentum over time."
                variant="maintainer"
                actionLabel="Submit your project"
                actionHref="/docs/category/repository-onboarding"
              />
              <PersonaCard
                emoji="🤝"
                title="Contributors"
                description="You occasionally contribute to open-source projects. Browse projects actively looking for help — filter by good-first-issue and help-wanted labels to find your next contribution."
                variant="contributor"
                actionLabel="Find issues to fix"
                actionHref="/gallery?goodFirstIssue=true"
              />
              <PersonaCard
                emoji="👤"
                title="Users"
                description="You use Power Platform and are looking for community-built tools, templates, and solutions. Discover hundreds of open-source projects ready to accelerate your work."
                variant="user"
                actionLabel="Browse the gallery"
                actionHref="/gallery"
              />
            </div>
          </section>

          <Heading as="h2" className={styles.sectionTitle}>Ecosystem at a Glance</Heading>
          <div data-testid="stats-row" className={styles.statsRow}>
            <StatCard
              emoji="🗂"
              value={numberFormatter.format(totalRepos)}
              label="Tracked Repositories"
            />
            <StatCard
              emoji="⚡"
              value={numberFormatter.format(activeRepos)}
              label="Active in Last 30 Days"
            />
            <StatCard
              emoji="🤝"
              value={`${numberFormatter.format(contributions.issueCount)} issues across ${numberFormatter.format(contributions.repoCount)} repos`}
              label="Open to Contributions"
            />
            <StatCard
              emoji="⭐"
              value={numberFormatter.format(totalStars)}
              label="Stars Across the Ecosystem"
            />
            {momentumPresentation && (
              <StatCard
                emoji="📈"
                {...momentumPresentation}
              />
            )}
          </div>
        </div>
      </main>
    </Layout>
  );
}
