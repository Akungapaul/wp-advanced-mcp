#!/usr/bin/env node
import { z } from 'zod';
import {
  WordPressRestClient,
  WPCLIClient,
  logger,
  createMcpServer,
  startServer
} from '@akungapaul/wp-mcp-shared';

const restClient = new WordPressRestClient({
  url: process.env.WORDPRESS_URL,
  username: process.env.WORDPRESS_USERNAME,
  appPassword: process.env.WORDPRESS_APP_PASSWORD
});

const cliClient = new WPCLIClient({
  enabled: process.env.ENABLE_WP_CLI === 'true',
  wpCliPath: process.env.WP_CLI_PATH,
  wordPressPath: process.env.WORDPRESS_PATH,
  sshHost: process.env.SSH_HOST,
  sshPort: process.env.SSH_PORT,
  sshUser: process.env.SSH_USER,
  sshKeyPath: process.env.SSH_KEY_PATH
});

const tools = [
  {
    name: 'execute_wp_cli',
    description: 'Execute a custom WP-CLI command (requires WP-CLI)',
    inputSchema: z.object({
      command: z.string().describe('WP-CLI command to execute (without "wp" prefix)'),
      format: z.enum(['json', 'table', 'csv', 'yaml', 'count', 'ids']).default('json').describe('Output format')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      const result = await cliClient.exec(args.command, { format: args.format });
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, result }, null, 2) }]
      };
    }
  },
  {
    name: 'database_query',
    description: 'Execute a custom database query (requires WP-CLI - SELECT queries only)',
    inputSchema: z.object({
      query: z.string().describe('SQL query to execute (SELECT queries recommended)'),
      read_only: z.boolean().default(true).describe('Only allow SELECT queries')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      if (args.read_only && !args.query.trim().toLowerCase().startsWith('select')) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'Only SELECT queries allowed in read-only mode' }, null, 2) }], isError: true };
      }
      const result = await cliClient.dbQuery(args.query);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, result }, null, 2) }]
      };
    }
  },
  {
    name: 'backup_database',
    description: 'Create a database backup (requires WP-CLI)',
    inputSchema: z.object({
      filename: z.string().optional().describe('Backup filename (auto-generated if not provided)')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      const filename = args.filename || `backup-${Date.now()}.sql`;
      const result = await cliClient.dbExport(filename);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, filename, result }, null, 2) }]
      };
    }
  },
  {
    name: 'optimize_database',
    description: 'Optimize WordPress database tables (requires WP-CLI)',
    inputSchema: z.object({}),
    handler: async () => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      const result = await cliClient.dbOptimize();
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, result }, null, 2) }]
      };
    }
  },
  {
    name: 'search_replace',
    description: 'Search and replace in database (requires WP-CLI - use carefully)',
    inputSchema: z.object({
      search: z.string().describe('Text to search for'),
      replace: z.string().describe('Replacement text'),
      tables: z.array(z.string()).optional().describe('Specific tables to search'),
      dry_run: z.boolean().default(true).describe('Preview changes without applying them')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      let command = `search-replace "${args.search}" "${args.replace}"`;
      if (args.tables?.length) {
        command += ` ${args.tables.join(' ')}`;
      } else {
        command += ' --all-tables';
      }
      if (args.dry_run) {
        command += ' --dry-run';
      }
      const result = await cliClient.exec(command);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, dry_run: args.dry_run, result }, null, 2) }]
      };
    }
  },
  {
    name: 'maintenance_mode',
    description: 'Enable or disable WordPress maintenance mode (requires WP-CLI)',
    inputSchema: z.object({
      enabled: z.boolean().describe('Enable (true) or disable (false) maintenance mode')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      const result = args.enabled
        ? await cliClient.enableMaintenanceMode()
        : await cliClient.disableMaintenanceMode();
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, maintenance_mode: args.enabled, result }, null, 2) }]
      };
    }
  },
  {
    name: 'export_content',
    description: 'Export WordPress content to XML (WXR format) (requires WP-CLI)',
    inputSchema: z.object({
      filename: z.string().optional().describe('Export filename'),
      post_type: z.string().optional().describe('Specific post type to export'),
      start_date: z.string().optional().describe('Start date (YYYY-MM-DD)'),
      end_date: z.string().optional().describe('End date (YYYY-MM-DD)')
    }),
    handler: async (args) => {
      if (!cliClient.enabled) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'WP-CLI not enabled' }, null, 2) }], isError: true };
      }
      const dir = args.filename ? args.filename.replace(/[^\/]+$/, '') || '.' : '.';
      const result = await cliClient.exportContent(dir);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, result }, null, 2) }]
      };
    }
  },
  {
    name: 'export_settings',
    description: 'Export site settings for backup',
    inputSchema: z.object({}),
    handler: async () => {
      const settings = await restClient.getSettings();
      return {
        content: [{ type: 'text', text: JSON.stringify({ settings, exported_at: new Date().toISOString() }, null, 2) }]
      };
    }
  },
  {
    name: 'import_settings',
    description: 'Import previously exported settings',
    inputSchema: z.object({
      settings: z.record(z.any()).describe('Settings object to import')
    }),
    handler: async (args) => {
      const result = await restClient.updateSettings(args.settings);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, imported: Object.keys(args.settings) }, null, 2) }]
      };
    }
  }
];

const server = createMcpServer('wp-advanced-mcp', '1.0.0', tools);
startServer(server);
logger.info('wp-advanced-mcp server started');
