import { ToolUIStringRegistry } from './types'

export const fileToolStrings: ToolUIStringRegistry = {
  file_read: (args) =>
    args.filePath ? `Reading file ${args.filePath}` : 'Reading file...',

  read_file: (args) =>
    args.filePath ? `Reading file ${args.filePath}` : 'Reading file...',

  file_write: (args) =>
    args.filePath ? `Generating and Writing file ${args.filePath}` : 'Generating and  Writing file...',

  write_file: (args) =>
    args.filePath ? `Generating and Writing file ${args.filePath}` : 'Generating and Writing file...',

  file_create: (args) =>
    args.filePath ? `Generating and Creating file ${args.filePath}` : 'Generating and Creating file...',

  file_delete: (args) =>
    args.filePath ? `Deleting file ${args.filePath}` : 'Deleting file...',

  file_move: (args) =>
    args.sourcePath ? `Moving file ${args.sourcePath}` : 'Moving file...',

  file_copy: (args) =>
    args.sourcePath ? `Copying file ${args.sourcePath}` : 'Copying file...',

  file_replace: (args) =>
    args.filePath ? `Replacing content in ${args.filePath}` : 'Replacing content in file...',

  edit_file: (args) =>
    args.filePath ? `Editing file ${args.filePath}` : 'Editing file...',

  file_exists: (args) =>
    args.filePath ? `Checking if ${args.filePath} exists` : 'Checking if file exists...',

  read_file_chunk: (args) =>
    args.filePath ? `Reading chunk from ${args.filePath}` : 'Reading file chunk...',

  grep_file: (args) =>
    args.pattern ? `Searching for "${args.pattern}"` : 'Searching in files...',

  directory_list: (args) =>
    args.filePath ? `Listing directory ${args.filePath}` : 'Listing directory contents...',

  list_directory: (args) =>
    args.filePath ? `Listing directory ${args.filePath}` : 'Listing directory contents...',

  ls: (args) =>
    args.filePath ? `Listing ${args.filePath}` : 'Listing files...',

  get_current_file: () =>
    'Getting current file...',

  get_opened_files: () =>
    'Getting opened files...',

  open_file: (args) =>
    args.filePath ? `Opening file ${args.filePath}` : 'Opening file...',

  file_search: (args) =>
    args.query ? `Searching files: ${args.query}` : 'Searching files...'
}
