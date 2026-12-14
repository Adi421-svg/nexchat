import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ArrowLeft, ArrowUpRight, Check, CheckCheck, ChevronDown, CircleHelp,
  Command, LogOut, MessageCircle, Moon, Paperclip,
  Plus, Search, Send, Settings2, Shield, Smile, Sun, Users, X,
} from 'lucide-react'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import './App.css'

type Profile = {
  id: string
  username: string
  display_name: string
  avatar_url: string | null
  status_text: string | null
  is_online: boolean
}
type Conversation = {
  id: string
  title: string | null
  kind: 'direct' | 'group'
  updated_at: string
  peer: Profile | null
  preview: string
  unread: number
}
type ChatMessage = {
  id: string
  conversation_id: string
  sender_id: string
  content: string | null
  created_at: string
  reply_to: string | null
  edited_at?: string | null
  profile?: Profile
  reactions?: Array<{ emoji: string; user_id: string }>
  attachments?: Array<{ file_name: string; storage_path: string; content_type: string; size_bytes: number }>
  is_read?: boolean
}

const shortTime = (value: string) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const dateLabel = (value: string) => {
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? shortTime(value)
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'N'

function Avatar({ name, src, online, size = '' }: { name: string; src?: string | null; online?: boolean; size?: string }) {
  return (
    <span className={`avatar ${size}`} aria-label={name}>
      {src ? <img src={src} alt="" /> : <span>{initials(name)}</span>}
      {online && <i className="presence" />}
    </span>
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'reset'>('login')
  const [authError, setAuthError] = useState('')
  const [notice, setNotice] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [username, setUsername] = useState('')
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [messageText, setMessageText] = useState('')
  const [search, setSearch] = useState('')
  const [messageSearch, setMessageSearch] = useState('')
  const [conversationFilter, setConversationFilter] = useState<'all' | 'unread' | 'groups'>('all')
  const [newChatOpen, setNewChatOpen] = useState(false)
  const [newChatKind, setNewChatKind] = useState<'direct' | 'group'>('direct')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('nexchat-theme') !== 'light')
  const [sending, setSending] = useState(false)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null)
  const [typing, setTyping] = useState(false)
  const [editingName, setEditingName] = useState('')
  const [editingUsername, setEditingUsername] = useState('')
  const [profileFile, setProfileFile] = useState<HTMLInputElement | null>(null)
  const [attachmentInput, setAttachmentInput] = useState<HTMLInputElement | null>(null)
  const [onlineUsers, setOnlineUsers] = useState<string[]>([])
  const listEnd = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLInputElement>(null)
  const inboxSearch = useRef<HTMLInputElement>(null)
  const typingChannel = useRef<RealtimeChannel | null>(null)
  const activeChat = conversations.find((chat) => chat.id === activeId) ?? null

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light'
    localStorage.setItem('nexchat-theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inboxSearch.current?.focus()
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) return
    let alive = true
    supabase.auth.getSession().then(({ data, error }) => {
      if (!alive) return
      if (error) setAuthError(error.message)
      setSession(data.session)
      setAuthLoading(false)
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      if (!nextSession) setProfile(null)
    })
    return () => {
      alive = false
      listener.subscription.unsubscribe()
    }
  }, [])

  const loadProfile = useCallback(async () => {
    if (!session?.user) return
    const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle()
    if (error) {
      setAuthError(error.message)
      return
    }
    if (data) {
      const current = data as Profile
      setProfile(current)
      setEditingName(current.display_name)
      setEditingUsername(current.username)
      return
    }
    const suggested = (session.user.user_metadata.username ?? session.user.email?.split('@')[0] ?? 'member')
      .toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20)
    const { data: created, error: createError } = await supabase.from('profiles').insert({
      id: session.user.id,
      username: `${suggested}_${session.user.id.slice(0, 5)}`,
      display_name: session.user.user_metadata.full_name ?? suggested,
    }).select().single()
    if (createError) setAuthError(createError.message)
    else setProfile(created as Profile)
  }, [session])

  useEffect(() => {
    void loadProfile()
  }, [loadProfile])

  const currentUserId = profile?.id
  useEffect(() => {
    if (!currentUserId) return
    const channel = supabase.channel('presence:global', {
      config: { private: true, presence: { key: currentUserId } },
    })
      .on('presence', { event: 'sync' }, () => {
        const users = Object.values(channel.presenceState()).flat()
          .map((presence) => (presence as { user_id?: string }).user_id)
          .filter((userId): userId is string => Boolean(userId))
        setOnlineUsers([...new Set(users)])
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void channel.track({ user_id: currentUserId })
      })
    return () => { void supabase.removeChannel(channel) }
  }, [currentUserId])

  const loadConversations = useCallback(async () => {
    if (!profile) return
    const { data: memberships, error } = await supabase.from('conversation_members')
      .select('conversation_id, last_read_at, conversations(id, title, kind, updated_at)')
      .eq('user_id', profile.id)
    if (error) {
      setNotice(error.message)
      return
    }
    const rows = memberships ?? []
    const next = await Promise.all(rows.map(async (membership: any) => {
      const conversation = membership.conversations
      const [{ data: members }, { data: latest }, { count }] = await Promise.all([
        supabase.from('conversation_members').select('user_id, profiles(id, username, display_name, avatar_url, status_text, is_online)')
          .eq('conversation_id', conversation.id).neq('user_id', profile.id),
        supabase.from('messages').select('content, created_at, sender_id').eq('conversation_id', conversation.id)
          .order('created_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('messages').select('id', { count: 'exact', head: true })
          .eq('conversation_id', conversation.id).gt('created_at', membership.last_read_at ?? '1970-01-01')
          .neq('sender_id', profile.id),
      ])
      const peer = (members?.[0] as any)?.profiles as Profile | undefined
      return {
        id: conversation.id,
        title: conversation.title,
        kind: conversation.kind,
        updated_at: latest?.created_at ?? conversation.updated_at,
        peer: peer ?? null,
        preview: latest?.content ?? (latest ? 'Attachment' : 'Start a conversation'),
        unread: count ?? 0,
        ...(peer ? { peer: { ...peer, is_online: onlineUsers.includes(peer.id) } } : {}),
      } as Conversation
    }))
    setConversations(next.sort((a, b) => b.updated_at.localeCompare(a.updated_at)))
    if (!activeId && next[0]) setActiveId(next[0].id)
  }, [profile, activeId, onlineUsers])

  useEffect(() => {
    void loadConversations()
  }, [loadConversations])

  const loadMessages = useCallback(async (conversationId: string) => {
    const { data, error } = await supabase.from('messages')
      .select('id, conversation_id, sender_id, content, created_at, edited_at, reply_to, profiles(id, username, display_name, avatar_url, status_text, is_online), message_reactions(emoji, user_id), attachments(file_name, storage_path, content_type, size_bytes)')
      .eq('conversation_id', conversationId).order('created_at', { ascending: true }).limit(100)
    if (error) {
      setNotice(error.message)
      return
    }
    const { data: readers } = await supabase.from('conversation_members').select('last_read_at')
      .eq('conversation_id', conversationId).neq('user_id', profile?.id)
    setMessages((data ?? []).map((row: any) => ({
      ...row,
      profile: row.profiles as Profile,
      reactions: row.message_reactions ?? [],
      attachments: row.attachments ?? [],
      is_read: !!readers?.length && readers.every((reader: { last_read_at: string }) => reader.last_read_at >= row.created_at),
    })))
    await supabase.from('conversation_members').update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId).eq('user_id', profile?.id)
    void loadConversations()
  }, [loadConversations, profile?.id])

  useEffect(() => {
    if (!activeId) {
      return
    }
    void loadMessages(activeId)
    const channel = supabase.channel(`conversation:${activeId}`, { config: { private: true } })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `conversation_id=eq.${activeId}` }, () => {
        void loadMessages(activeId)
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members', filter: `conversation_id=eq.${activeId}` }, () => {
        void loadMessages(activeId)
      })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload.user_id !== profile?.id) {
          setTyping(true)
          window.setTimeout(() => setTyping(false), 1800)
        }
      })
      .subscribe()
    typingChannel.current = channel
    return () => {
      if (typingChannel.current === channel) typingChannel.current = null
      void supabase.removeChannel(channel)
    }
  }, [activeId, loadMessages, profile?.id])

  useEffect(() => {
    listEnd.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const submitAuth = async (event: FormEvent) => {
    event.preventDefault()
    setAuthError('')
    if (authMode === 'reset') {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/` })
      setAuthError(error?.message ?? 'Password reset link sent. Check your inbox.')
      return
    }
    if (authMode === 'signup') {
      const safeUsername = username.trim().toLowerCase().replace(/^@/, '')
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { username: safeUsername, display_name: safeUsername } },
      })
      setAuthError(error?.message ?? 'Check your email to verify your account.')
      return
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) setAuthError(error.message)
  }

  const sendMessage = async (event?: FormEvent) => {
    event?.preventDefault()
    const content = messageText.trim()
    if (!content || !activeId || sending || !profile) return
    setSending(true)
    setMessageText('')
    const { error } = editingMessage
      ? await supabase.from('messages').update({ content, edited_at: new Date().toISOString() }).eq('id', editingMessage.id)
      : await supabase.from('messages').insert({
        conversation_id: activeId,
        sender_id: profile.id,
        content,
        reply_to: replyTo?.id ?? null,
      })
    if (error) {
      setMessageText(content)
      setNotice(error.message)
    } else {
      setReplyTo(null)
      setEditingMessage(null)
      await loadMessages(activeId)
      void loadConversations()
    }
    setSending(false)
    composer.current?.focus()
  }

  const deleteMessage = async (message: ChatMessage) => {
    if (!window.confirm('Delete this message for everyone in the conversation?')) return
    const paths = message.attachments?.map((attachment) => attachment.storage_path) ?? []
    if (paths.length) {
      const { error: storageError } = await supabase.storage.from('chat-attachments').remove(paths)
      if (storageError) {
        setNotice(storageError.message)
        return
      }
    }
    const { error } = await supabase.from('messages').delete().eq('id', message.id)
    if (error) setNotice(error.message)
    else if (activeId) void loadMessages(activeId)
  }

  const createConversation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const handle = String(formData.get('username') ?? '').trim().replace(/^@/, '').toLowerCase()
    if (!handle) return
    const { data, error } = await supabase.rpc('get_or_create_direct_conversation', { target_username: handle })
    if (error) setNotice(error.message)
    else {
      setNewChatOpen(false)
      await loadConversations()
      setActiveId(data as string)
    }
  }

  const createGroup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const title = String(formData.get('title') ?? '').trim()
    const usernames = String(formData.get('members') ?? '').split(',').map((item) => item.trim().replace(/^@/, '')).filter(Boolean)
    if (!title || !usernames.length) return
    const { data, error } = await supabase.rpc('create_group_conversation', { group_title: title, member_usernames: usernames })
    if (error) setNotice(error.message)
    else {
      setNewChatOpen(false)
      await loadConversations()
      setActiveId(data as string)
    }
  }

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault()
    if (!profile) return
    const { data, error } = await supabase.from('profiles').update({
      display_name: editingName.trim(),
      username: editingUsername.trim().toLowerCase().replace(/^@/, ''),
    }).eq('id', profile.id).select().single()
    if (error) setNotice(error.message)
    else {
      setProfile(data as Profile)
      setNotice('Profile updated')
      setSettingsOpen(false)
      void loadConversations()
    }
  }

  const uploadAvatar = async (file: File) => {
    if (!profile) return
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
      setNotice('Choose an image smaller than 5 MB')
      return
    }
    const path = `${profile.id}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
    const { error: uploadError } = await supabase.storage.from('profile-avatars').upload(path, file, { upsert: false })
    if (uploadError) {
      setNotice(uploadError.message)
      return
    }
    const { data } = supabase.storage.from('profile-avatars').getPublicUrl(path)
    const { data: updated, error } = await supabase.from('profiles').update({ avatar_url: data.publicUrl })
      .eq('id', profile.id).select().single()
    if (error) setNotice(error.message)
    else {
      setProfile(updated as Profile)
      setNotice('Profile photo updated')
    }
  }

  const uploadAttachment = async (file: File) => {
    if (!profile || !activeId) return
    if (file.size > 25 * 1024 * 1024) {
      setNotice('Files must be smaller than 25 MB')
      return
    }
    const allowed = /^(image\/|video\/|audio\/|application\/pdf|text\/plain|application\/zip|application\/vnd\.openxmlformats|application\/msword)/
    if (!allowed.test(file.type)) {
      setNotice('This file type is not supported')
      return
    }
    setSending(true)
    const path = `${profile.id}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
    const { error: uploadError } = await supabase.storage.from('chat-attachments').upload(path, file, { upsert: false })
    if (uploadError) {
      setNotice(uploadError.message)
      setSending(false)
      return
    }
    const { data: message, error: messageError } = await supabase.from('messages').insert({
      conversation_id: activeId,
      sender_id: profile.id,
      content: file.name,
    }).select('id').single()
    if (messageError) {
      await supabase.storage.from('chat-attachments').remove([path])
      setNotice(messageError.message)
      setSending(false)
      return
    }
    const { error } = await supabase.from('attachments').insert({
      message_id: message.id,
      storage_path: path,
      file_name: file.name,
      content_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
    })
    if (error) setNotice(error.message)
    else if (activeId) {
      await loadMessages(activeId)
      void loadConversations()
    }
    setSending(false)
  }

  const openAttachment = async (path: string) => {
    const pendingWindow = window.open('about:blank', '_blank')
    if (!pendingWindow) {
      setNotice('Allow pop-ups to open this private attachment')
      return
    }
    const { data, error } = await supabase.storage.from('chat-attachments').createSignedUrl(path, 60)
    if (error) {
      pendingWindow.close()
      setNotice(error.message)
    } else {
      pendingWindow.opener = null
      pendingWindow.location.href = data.signedUrl
    }
  }

  const reactToMessage = async (message: ChatMessage, emoji: string) => {
    if (!profile) return
    const existing = message.reactions?.find((reaction) => reaction.user_id === profile.id && reaction.emoji === emoji)
    const result = existing
      ? await supabase.from('message_reactions').delete().eq('message_id', message.id).eq('user_id', profile.id).eq('emoji', emoji)
      : await supabase.from('message_reactions').insert({ message_id: message.id, user_id: profile.id, emoji })
    if (result.error) setNotice(result.error.message)
    else if (activeId) void loadMessages(activeId)
  }

  const visibleConversations = useMemo(() => {
    const term = search.trim().toLowerCase()
    return conversations.filter((chat) => {
      if (conversationFilter === 'unread' && chat.unread === 0) return false
      if (conversationFilter === 'groups' && chat.kind !== 'group') return false
      if (!term) return true
      return `${chat.title ?? ''} ${chat.peer?.display_name ?? ''} ${chat.peer?.username ?? ''} ${chat.preview}`.toLowerCase().includes(term)
    })
  }, [conversations, conversationFilter, search])

  if (!isSupabaseConfigured) return <SetupScreen />
  if (authLoading) return <div className="loading-screen"><div className="brand-mark">N</div><span className="loader" /> Securing your connection</div>
  if (!session) return (
    <AuthScreen
      mode={authMode}
      setMode={setAuthMode}
      error={authError}
      email={email}
      setEmail={setEmail}
      password={password}
      setPassword={setPassword}
      username={username}
      setUsername={setUsername}
      onSubmit={submitAuth}
      darkMode={darkMode}
      setDarkMode={setDarkMode}
    />
  )
  if (!profile) return <div className="loading-screen"><div className="brand-mark">N</div><span className="loader" /> Setting up your profile</div>

  return (
    <main className="app-shell">
      <aside className="rail">
        <button className="brand-mark" aria-label="NEXCHAT home" onClick={() => setActiveId(null)}>N</button>
        <div className="rail-divider" />
        <button className="rail-button active" aria-label="Messages" onClick={() => setActiveId(null)}><MessageCircle size={19} /><i /></button>
        <button className="rail-button" aria-label="Create group" onClick={() => { setNewChatKind('group'); setNewChatOpen(true) }}><Users size={19} /></button>
        <div className="rail-spacer" />
        <button className="rail-button" aria-label="Help" onClick={() => setNotice('Need help? See the setup guide in README.md.')}><CircleHelp size={18} /></button>
        <button className="rail-button" aria-label="Settings" onClick={() => setSettingsOpen(true)}><Settings2 size={19} /></button>
        <button className="rail-profile" aria-label="Your profile" onClick={() => setSettingsOpen(true)}>
          <Avatar name={profile.display_name} src={profile.avatar_url} size="small" />
        </button>
      </aside>

      <section className={`inbox ${activeId ? 'mobile-hidden' : ''}`}>
        <div className="inbox-top">
          <div className="inbox-title">
            <div><p className="eyebrow">YOUR SPACE</p><h1>Messages<span className="title-dot">.</span></h1></div>
            <button className="icon-button" aria-label="Start a conversation" onClick={() => setNewChatOpen(true)}><Plus size={19} /></button>
          </div>
          <label className="search-field"><Search size={16} /><input ref={inboxSearch} placeholder="Search conversations" value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>⌘ K</kbd></label>
          <div className="inbox-tabs">
            <button className={conversationFilter === 'all' ? 'selected' : ''} onClick={() => setConversationFilter('all')}>All <span>{conversations.length}</span></button>
            <button className={conversationFilter === 'unread' ? 'selected' : ''} onClick={() => setConversationFilter('unread')}>Unread <span>{conversations.filter((chat) => chat.unread > 0).length || ''}</span></button>
            <button className={conversationFilter === 'groups' ? 'selected' : ''} onClick={() => setConversationFilter('groups')}>Groups <span>{conversations.filter((chat) => chat.kind === 'group').length || ''}</span></button>
          </div>
        </div>
        <div className="conversation-list">
          {visibleConversations.length ? visibleConversations.map((chat) => {
            const name = chat.kind === 'group' ? chat.title ?? 'Untitled group' : chat.peer?.display_name ?? chat.peer?.username ?? 'New conversation'
            return (
              <button key={chat.id} className={`conversation-item ${activeId === chat.id ? 'current' : ''}`} onClick={() => { setMessages([]); setMessageSearch(''); setActiveId(chat.id) }}>
                <Avatar name={name} src={chat.peer?.avatar_url} online={chat.peer?.is_online} />
                <span className="conversation-info">
                  <span className="conversation-heading"><strong>{name}</strong><time>{dateLabel(chat.updated_at)}</time></span>
                  <span className="conversation-preview">{chat.kind === 'direct' && chat.peer?.status_text ? `${chat.peer.status_text} · ` : ''}{chat.preview}</span>
                </span>
                {chat.unread > 0 && <span className="unread-count">{chat.unread > 9 ? '9+' : chat.unread}</span>}
              </button>
            )
          }) : (
            <div className="empty-inbox"><div className="empty-icon"><MessageCircle size={22} /></div><strong>{search ? 'Nothing found' : 'Your inbox is quiet'}</strong><p>{search ? 'Try another name or keyword.' : 'Start a conversation and bring your people together.'}</p>{!search && <button className="text-button" onClick={() => setNewChatOpen(true)}>Start a chat <ArrowUpRight size={14} /></button>}</div>
          )}
        </div>
        <div className="inbox-footer"><span className="status-dot" /> All systems operational <span className="footer-version">NEXCHAT / 01</span></div>
      </section>

      <section className="chat-pane">
        {activeChat ? (
          <>
            <header className="chat-header">
              <button className="mobile-back icon-button" onClick={() => { setMessages([]); setMessageSearch(''); setActiveId(null) }} aria-label="Back"><ArrowLeft size={18} /></button>
              <Avatar name={activeChat.kind === 'group' ? activeChat.title ?? 'Group' : activeChat.peer?.display_name ?? 'Member'} src={activeChat.peer?.avatar_url} online={activeChat.peer?.is_online} />
              <div className="chat-heading"><strong>{activeChat.kind === 'group' ? activeChat.title : activeChat.peer?.display_name ?? activeChat.peer?.username}</strong><span>{typing ? 'typing…' : activeChat.kind === 'group' ? 'Group conversation' : activeChat.peer?.is_online ? 'Online now' : activeChat.peer?.status_text || 'NEXCHAT member'}</span></div>
              <div className="chat-actions"><button className="icon-button" aria-label="Search messages" onClick={() => document.getElementById('message-search')?.focus()}><Search size={17} /></button></div>
            </header>
            <div className="chat-search"><Search size={14} /><input id="message-search" placeholder="Find in this conversation" value={messageSearch} onChange={(event) => setMessageSearch(event.target.value)} /><button onClick={() => setMessageSearch('')} aria-label="Clear search"><X size={14} /></button></div>
            <div className="messages-area">
              <div className="message-date"><span />This is the beginning of something good<span /></div>
              {messages.filter((message) => !messageSearch.trim() || message.content?.toLowerCase().includes(messageSearch.trim().toLowerCase())).map((message, index) => {
                const own = message.sender_id === profile.id
                const previous = messages[index - 1]
                const showSender = !own && (!previous || previous.sender_id !== message.sender_id)
                return (
                  <motion.div key={message.id} initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} className={`message-row ${own ? 'mine' : ''}`}>
                    {!own && showSender && <Avatar name={message.profile?.display_name ?? 'Member'} src={message.profile?.avatar_url} size="tiny" />}
                    {!own && !showSender && <span className="message-avatar-space" />}
                    <div className="message-stack">
                      {showSender && <span className="message-sender">{message.profile?.display_name ?? 'Member'}</span>}
                      {message.reply_to && <div className="reply-quote">↳ Replying to a message</div>}
                      <div className={`message-bubble ${own ? 'mine' : ''}`}>
                        {message.content && !message.attachments?.length && <p>{message.content}</p>}
                        <div className="message-meta"><time>{shortTime(message.created_at)}{message.edited_at ? ' · edited' : ''}</time>{own && (message.is_read ? <CheckCheck size={13} className="read-icon" /> : <Check size={12} />)}</div>
                      </div>
                      {message.attachments?.map((attachment) => <button className="attachment-card" key={attachment.storage_path} onClick={() => void openAttachment(attachment.storage_path)}>
                        <Paperclip size={14} /><span><b>{attachment.file_name}</b><small>{(attachment.size_bytes / 1024 / 1024).toFixed(1)} MB · private file</small></span><ArrowUpRight size={13} />
                      </button>)}
                      {!!message.reactions?.length && <div className="reaction-list">{message.reactions.map((reaction) => <button key={`${reaction.emoji}-${reaction.user_id}`} onClick={() => void reactToMessage(message, reaction.emoji)}>{reaction.emoji}</button>)}</div>}
                      <div className="message-tools">
                        <button title="Reply" onClick={() => { setReplyTo(message); composer.current?.focus() }}>↩</button>
                        <button title="React with a heart" onClick={() => void reactToMessage(message, '💙')}>♡</button>
                        {own && !message.attachments?.length && <button title="Edit message" onClick={() => { setEditingMessage(message); setMessageText(message.content ?? ''); composer.current?.focus() }}>✎</button>}
                        {own && <button title="Delete message" onClick={() => void deleteMessage(message)}>×</button>}
                      </div>
                    </div>
                  </motion.div>
                )
              })}
              {typing && <div className="typing-indicator"><i /><i /><i /></div>}
              <div ref={listEnd} />
            </div>
            <form className="composer-wrap" onSubmit={(event) => void sendMessage(event)}>
              {(replyTo || editingMessage) && <div className="replying-to"><span>{editingMessage ? 'Editing your message' : <>Replying to <b>{replyTo?.profile?.display_name ?? 'message'}</b></>}</span><button type="button" aria-label="Cancel" onClick={() => { setReplyTo(null); setEditingMessage(null); setMessageText('') }}><X size={14} /></button></div>}
              <div className="composer">
                <input className="hidden-input" type="file" ref={(node) => setAttachmentInput(node)} onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void uploadAttachment(file)
                  event.target.value = ''
                }} />
                <button type="button" className="composer-tool" title="Attach a file" onClick={() => attachmentInput?.click()}><Paperclip size={18} /></button>
                <input ref={composer} value={messageText} onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault()
                    void sendMessage()
                  }
                }} onChange={(event) => {
                  setMessageText(event.target.value)
                  if (typingChannel.current) void typingChannel.current.send({ type: 'broadcast', event: 'typing', payload: { user_id: profile.id } })
                }} placeholder="Write a message..." aria-label="Message" />
                <button type="button" className="composer-tool emoji-tool" title="Add a heart reaction" onClick={() => setMessageText((text) => `${text} 💙`)}><Smile size={18} /></button>
                <button className="send-button" type="submit" disabled={!messageText.trim() || sending} aria-label="Send message"><Send size={16} /></button>
              </div>
              <div className="composer-hint"><span><Command size={11} /> + Enter to send</span><span>Messages are private to this conversation <Shield size={11} /></span></div>
            </form>
          </>
        ) : (
          <div className="welcome-panel">
            <div className="welcome-orbit"><div className="orbit-ring" /><div className="orbit-core"><div className="brand-mark large">N</div></div><div className="orbit-dot dot-one" /><div className="orbit-dot dot-two" /></div>
            <p className="eyebrow">A LITTLE CLOSER, ALWAYS</p>
            <h2>Make room for<br /><span>good conversations.</span></h2>
            <p className="welcome-copy">Your conversations, thoughtfully connected.<br />Pick a chat or start something new.</p>
            <button className="primary-button" onClick={() => setNewChatOpen(true)}><Plus size={16} /> Start a conversation</button>
            <div className="welcome-footnote"><span className="status-dot" /> Your space is ready</div>
          </div>
        )}
      </section>

      <AnimatePresence>
        {newChatOpen && <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) setNewChatOpen(false) }}>
          <motion.div className="dialog" initial={{ opacity: 0, y: 14, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }} role="dialog" aria-modal="true" aria-labelledby="new-chat-title">
            <div className="dialog-head"><div><p className="eyebrow">MAKE A CONNECTION</p><h2 id="new-chat-title">New conversation</h2></div><button className="icon-button" onClick={() => setNewChatOpen(false)} aria-label="Close"><X size={18} /></button></div>
            <div className="dialog-tabs"><button className={newChatKind === 'direct' ? 'selected' : ''} onClick={() => setNewChatKind('direct')}>Direct message</button><button className={newChatKind === 'group' ? 'selected' : ''} onClick={() => setNewChatKind('group')}>Group</button></div>
            {newChatKind === 'direct' ? <form onSubmit={(event) => void createConversation(event)}>
              <label className="form-label">Find someone by username</label>
              <div className="username-input"><span>@</span><input name="username" placeholder="their_username" autoFocus required pattern="[A-Za-z0-9_]{3,24}" title="Use 3–24 letters, numbers, or underscores" /></div>
              <p className="form-help">They’ll need an NEXCHAT account. Their email stays private.</p>
              <button className="primary-button full-width" type="submit">Continue <ArrowUpRight size={15} /></button>
            </form> : <form onSubmit={(event) => void createGroup(event)}>
                <label className="form-label">Group name</label><input className="text-input" name="title" placeholder="Weekend plans" required maxLength={60} />
                <label className="form-label">Add members <span>(usernames, comma-separated)</span></label><input className="text-input" name="members" placeholder="alex, sam" required />
                <p className="form-help">Add up to 49 NEXCHAT usernames, separated by commas.</p>
                <button className="secondary-button full-width" type="submit">Create group</button>
              </form>}
          </motion.div>
        </motion.div>}
        {settingsOpen && <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false) }}>
          <motion.div className="dialog settings-dialog" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>
            <div className="dialog-head"><div><p className="eyebrow">YOUR ACCOUNT</p><h2>Profile & settings</h2></div><button className="icon-button" onClick={() => setSettingsOpen(false)} aria-label="Close"><X size={18} /></button></div>
            <div className="settings-person"><Avatar name={profile.display_name} src={profile.avatar_url} size="large" /><div><strong>{profile.display_name}</strong><span>@{profile.username}</span></div></div>
            <form onSubmit={(event) => void saveProfile(event)} className="settings-form">
              <div className="avatar-edit"><Avatar name={profile.display_name} src={profile.avatar_url} size="large" /><div><strong>Profile photo</strong><span>JPG, PNG or GIF · up to 5 MB</span></div><input className="hidden-input" type="file" accept="image/*" ref={(node) => setProfileFile(node)} onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void uploadAvatar(file)
                event.target.value = ''
              }} /><button type="button" className="secondary-button" onClick={() => profileFile?.click()}>Upload</button></div>
              <label className="form-label">Display name</label><input className="text-input" value={editingName} onChange={(event) => setEditingName(event.target.value)} required maxLength={60} />
              <label className="form-label">Username</label><div className="username-input"><span>@</span><input value={editingUsername} onChange={(event) => setEditingUsername(event.target.value)} required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]{3,24}" /></div>
              <button className="primary-button full-width" type="submit">Save changes <Check size={15} /></button>
            </form>
            <button className="settings-row" onClick={() => setDarkMode((mode) => !mode)}>{darkMode ? <Sun size={16} /> : <Moon size={16} />}<span>Appearance</span><strong>{darkMode ? 'Dark' : 'Light'}</strong><ChevronDown size={14} /></button>
            <button className="settings-row danger-row" onClick={() => void supabase.auth.signOut()}><LogOut size={16} /><span>Sign out</span><ArrowUpRight size={14} /></button>
          </motion.div>
        </motion.div>}
        {notice && <motion.button className="toast" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} onClick={() => setNotice('')}><span className="toast-icon"><Check size={14} /></span>{notice}<X size={14} /></motion.button>}
      </AnimatePresence>
    </main>
  )
}

function SetupScreen() {
  return <main className="setup-screen">
    <header className="setup-top"><div className="brand-lockup"><div className="brand-mark">N</div><span>NEXCHAT</span></div><span className="setup-label"><i /> SETUP REQUIRED</span></header>
    <section className="setup-content">
      <p className="eyebrow">YOUR NEXT CONVERSATION STARTS HERE</p>
      <h1>A calmer way<br />to <span>stay connected.</span></h1>
      <p className="setup-copy">Private by design. Present by default.<br />Your people, all in one considered space.</p>
      <div className="setup-card"><div className="setup-card-icon"><Shield size={20} /></div><div><strong>Connect your Supabase project</strong><p>Add your project URL and anon key to <code>.env</code>, then run the SQL setup. The app needs this to enable sign-in and private conversations.</p><a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Open Supabase dashboard <ArrowUpRight size={13} /></a></div></div>
      <div className="setup-steps"><span><b>01</b> Copy <code>.env.example</code> to <code>.env</code></span><span><b>02</b> Run <code>supabase/schema.sql</code></span><span><b>03</b> Start your conversation</span></div>
    </section>
    <footer className="setup-footer"><span>© 2026 NEXCHAT</span><span>CONVERSATIONS, CONSIDERED.</span></footer>
  </main>
}

function AuthScreen({ mode, setMode, error, email, setEmail, password, setPassword, username, setUsername, onSubmit, darkMode, setDarkMode }: {
  mode: 'login' | 'signup' | 'reset'
  setMode: (mode: 'login' | 'signup' | 'reset') => void
  error: string
  email: string
  setEmail: (value: string) => void
  password: string
  setPassword: (value: string) => void
  username: string
  setUsername: (value: string) => void
  onSubmit: (event: FormEvent) => void
  darkMode: boolean
  setDarkMode: (value: boolean | ((current: boolean) => boolean)) => void
}) {
  const [googleError, setGoogleError] = useState('')
  const title = mode === 'signup' ? 'A better kind of connected.' : mode === 'reset' ? 'Let’s get you back in.' : 'Good to have you back.'
  return <main className="auth-page">
    <section className="auth-story">
      <header className="auth-brand"><div className="brand-lockup"><div className="brand-mark">N</div><span>NEXCHAT</span></div><button className="theme-toggle" onClick={() => setDarkMode((current) => !current)} aria-label="Toggle theme">{darkMode ? <Sun size={17} /> : <Moon size={17} />}</button></header>
      <div className="auth-story-content"><div className="story-grid"><div className="story-line line-a" /><div className="story-line line-b" /><div className="story-line line-c" /><div className="story-node node-a" /><div className="story-node node-b" /><div className="story-node node-c" /><div className="story-center"><div className="brand-mark large">N</div></div><span className="story-label label-a">YOUR PEOPLE</span><span className="story-label label-b">YOUR MOMENT</span><span className="story-label label-c">YOUR SPACE</span></div><p className="eyebrow">CONVERSATIONS, CONSIDERED.</p><h1>Closer, without<br />the <span>noise.</span></h1><p className="story-copy">A quieter place for the people who make<br />your days feel like yours.</p><div className="story-bottom"><div className="story-signal"><i /><i /><i /></div><span>PRIVATE BY DESIGN</span><span>01 — 03</span></div></div>
    </section>
    <section className="auth-form-side">
      <div className="auth-form-wrap">
        <div className="auth-mobile-brand"><div className="brand-mark">N</div><span>NEXCHAT</span></div>
        <p className="eyebrow">{mode === 'signup' ? 'YOUR SPACE IS WAITING' : mode === 'reset' ? 'ACCOUNT RECOVERY' : 'WELCOME BACK'}</p>
        <h2>{title}</h2><p className="auth-subtitle">{mode === 'signup' ? 'Create an account. Find your people.' : mode === 'reset' ? 'Enter your email and we’ll send a reset link.' : 'Sign in and pick up right where you left off.'}</p>
        <form className="auth-form" onSubmit={onSubmit}>
          {mode === 'signup' && <label>Username<div className="auth-input with-prefix"><span>@</span><input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="yourname" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]{3,24}" autoComplete="username" /></div></label>}
          <label>Email address<div className="auth-input"><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required autoComplete="email" /></div></label>
          {mode !== 'reset' && <label>Password<div className="auth-input"><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" minLength={8} required autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></div></label>}
          {mode === 'login' && <button type="button" className="forgot-link" onClick={() => setMode('reset')}>Forgot password?</button>}
          <button type="submit" className="primary-button auth-submit">{mode === 'signup' ? 'Create your account' : mode === 'reset' ? 'Send reset link' : 'Sign in'} <ArrowUpRight size={15} /></button>
        </form>
        {(error || googleError) && <p className={`auth-message ${error.includes('Check your email') || error.includes('sent') ? 'success' : ''}`} role="status">{error || googleError}</p>}
        {mode !== 'reset' && <><div className="auth-divider"><span />or continue with<span /></div><button className="google-button" onClick={() => void supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin } }).then(({ error: oauthError }) => setGoogleError(oauthError?.message ?? ''))}><GoogleIcon /> Continue with Google</button></>}
        <p className="auth-switch">{mode === 'signup' ? 'Already part of the conversation?' : mode === 'reset' ? 'Remembered your password?' : 'New to NEXCHAT?'} <button onClick={() => { setMode(mode === 'signup' ? 'login' : mode === 'reset' ? 'login' : 'signup') }}>{mode === 'signup' || mode === 'reset' ? 'Sign in' : 'Create an account'}</button></p>
        <div className="auth-privacy"><Shield size={13} /> Your conversations are only visible to their members.</div>
      </div>
      <footer className="auth-legal"><span>© 2026 NEXCHAT</span><span>MADE FOR YOUR PEOPLE</span></footer>
    </section>
  </main>
}

function GoogleIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path fill="#4285F4" d="M19.6 10.23c0-.68-.06-1.36-.18-2.02H10v3.82h5.39a4.6 4.6 0 0 1-2 3.02v2.48h3.24c1.9-1.75 2.97-4.33 2.97-7.3Z" /><path fill="#34A853" d="M10 20c2.7 0 4.98-.9 6.63-2.47l-3.24-2.48c-.9.61-2.05.97-3.39.97-2.6 0-4.8-1.75-5.59-4.1H1.07v2.56A10 10 0 0 0 10 20Z" /><path fill="#FBBC05" d="M4.41 11.92a6 6 0 0 1 0-3.84V5.52H1.07a10 10 0 0 0 0 8.96l3.34-2.56Z" /><path fill="#EA4335" d="M10 3.98c1.47 0 2.8.5 3.84 1.52l2.88-2.88C14.97.98 12.7 0 10 0a10 10 0 0 0-8.93 5.52l3.34 2.56c.79-2.35 2.99-4.1 5.59-4.1Z" /></svg>
}

export default App
