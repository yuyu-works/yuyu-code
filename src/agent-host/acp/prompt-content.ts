import type { ContentBlock } from '@agentclientprotocol/sdk/unstable'
import type { PromptBlock } from '../connection'
import { base64Size, fileBaseName } from '../replayed-content'

/** Kettu's prompt blocks as ACP content blocks. */
export function contentBlocks(prompt: readonly PromptBlock[], agy = false): ContentBlock[] {
  return prompt.map((block): ContentBlock => {
    switch (block.type) {
      case 'text':
        return { type: 'text', text: block.text }
      case 'image':
        return {
          type: 'image',
          mimeType: block.mimeType,
          data: block.data,
          ...(block.uri !== undefined ? { uri: block.uri } : {}),
        }
      case 'audio':
        return {
          type: 'audio',
          mimeType: block.mimeType,
          data: block.data,
        }
      case 'resource_link':
        return {
          type: 'resource_link',
          uri: block.uri,
          name: block.name,
          ...(block.mimeType !== undefined ? { mimeType: block.mimeType } : {}),
          ...(block.size !== undefined ? { size: block.size } : {}),
        }
      case 'resource':
        if ('text' in block.resource) {
          return {
            type: 'resource',
            resource: {
              uri: block.resource.uri,
              mimeType: block.resource.mimeType,
              text: block.resource.text,
            },
          }
        }
        // Downgrade binary blob resources (e.g. PDF/video) to resource links for agy so
        // OpenAI-wire-protocol models do not reject inline data and poison the session history.
        if (agy && block.resource.uri !== '') {
          return {
            type: 'resource_link',
            uri: block.resource.uri,
            name: fileBaseName(block.resource.uri),
            ...(block.resource.mimeType ? { mimeType: block.resource.mimeType } : {}),
            size: base64Size(block.resource.blob),
          }
        }
        return {
          type: 'resource',
          resource: {
            uri: block.resource.uri,
            mimeType: block.resource.mimeType,
            blob: block.resource.blob,
          },
        }
    }
  })
}
