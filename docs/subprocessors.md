# Subprocessors and Platform Dependency

**App**: FirstTry - Audit Evidence Snapshot for Jira (release 3.0.0)  
**Last updated**: 2026-12-11

## Platform

The app runs entirely on **Atlassian Forge**, the application platform of Atlassian. Atlassian provides the runtime, the storage in which the app keeps its records, and the Jira Cloud site that the app reads. FirstTry Solutions operates no server, database or storage service of its own for this app.

## Subprocessors

For the infrastructure providers that Atlassian uses for Forge and Jira Cloud, see Atlassian's own list: [Atlassian subprocessors](https://trust-center.atlassian.com/subprocessors). That list is maintained by Atlassian and is authoritative. FirstTry Solutions does not select or change those providers.

## What the app does not use

The app declares no external network permission and no remote endpoint. It uses no analytics service, no external logging service, no data warehouse, no e-mail or SMS service and no payment processor of its own. Payment is handled through the Atlassian Marketplace.

## Data location

The app's records are held in Forge storage that belongs to your installation, in the location that Atlassian provides for your Jira site. The app does not choose, switch or enforce a data location of its own.

## Copies

Soft-deleted copies and backups that Atlassian keeps for Forge storage follow Atlassian's own retention policy. FirstTry Solutions does not operate any backup of customer evidence and cannot shorten or verify Atlassian's retention.

## Changes

Changes to Atlassian's providers are announced by Atlassian. This page will be updated if the app begins to use any service outside the Atlassian platform.

## Contact

**contact.us@opsiq.solutions**. See also [Privacy](privacy.html) and [Security](security.html).
