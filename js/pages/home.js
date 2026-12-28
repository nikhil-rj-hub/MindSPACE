// Home / Social Feed Page (#/home, #/)

const MAX_POST_CONTENT_LENGTH = 5000;
const FEED_PAGE_SIZE = 20;

function _formatPostDate(dateString) {
  if (typeof dateString !== 'string' || !dateString.trim()) return 'Unknown time';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 'Unknown time';

  const diff = Date.now() - date.getTime();
  if (diff < 0) return 'just now';

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return 'a few seconds ago';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function _isSafeFeedAvatarUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function _isOnFeedRoute() {
  if (!Storage.isLoggedIn()) return false;
  const route = Router.current();
  return route === '/home' || route === '/';
}

function HomePage() {
  if (!Storage.isLoggedIn()) {
    Router.navigate('/login');
    return Loader();
  }

  const container = createElement('div', 'page-wrapper');
  container.appendChild(Header());

  const body = createElement('div', 'page-body');

  // State (scoped per mount so account switching never leaks prior feed data)
  let posts = [];
  let offset = 0;
  let hasMore = false;
  let isLoadingFeed = false;
  let isLoadingMore = false;
  let feedRequestSeq = 0;
  const likingIds = new Set();
  const deletingIds = new Set();

  // Title row
  const titleRow = createElement('div', 'page-title');
  const titleText = createElement('span', '', 'Feed');
  const titleActions = createElement('div', 'page-title-actions');

  const postBtn = createElement('button', 'btn btn-ghost', '', { type: 'button' });
  postBtn.style.fontSize = '0.9rem';
  postBtn.style.fontWeight = '500';
  postBtn.style.color = 'var(--text-secondary)';
  postBtn.appendChild(document.createTextNode('Post '));
  const postIcon = createElement('span', '', '+');
  postIcon.style.cssText =
    'display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:1.5px solid var(--border-strong);border-radius:50%;font-size:0.85rem;margin-left:0.35rem;vertical-align:middle;';
  postBtn.appendChild(postIcon);
  postBtn.onclick = () => openPostModal(null);

  titleActions.appendChild(postBtn);
  titleRow.appendChild(titleText);
  titleRow.appendChild(titleActions);
  body.appendChild(titleRow);

  // 2-column feed grid
  const feedGrid = createElement('div', 'feed-grid');
  feedGrid.id = 'posts-container';
  body.appendChild(feedGrid);

  // Pagination / status footer
  const feedFooter = createElement('div', 'feed-footer text-center mt-6');
  body.appendChild(feedFooter);

  container.appendChild(body);

  const getCurrentUserId = () => {
    const user = Storage.getUser();
    return user && typeof user.id === 'string' && user.id ? user.id : null;
  };

  const handleToggleLike = async (post, likeBtn) => {
    if (likingIds.has(post.id)) return;
    likingIds.add(post.id);
    likeBtn.disabled = true;

    const wasLiked = Boolean(post.liked_by_me);

    try {
      if (wasLiked) {
        await API.unlikePost(post.id);
        if (!_isOnFeedRoute()) return;
        posts = posts.map((item) =>
          item.id === post.id
            ? {
                ...item,
                liked_by_me: false,
                like_count: Math.max(0, (item.like_count || 0) - 1),
              }
            : item
        );
      } else {
        const res = await API.likePost(post.id);
        if (!_isOnFeedRoute()) return;
        if (!res || res.liked !== true) {
          throw new APIError('Unexpected response while liking post.', { status: 502 });
        }
        posts = posts.map((item) =>
          item.id === post.id
            ? {
                ...item,
                liked_by_me: true,
                like_count: (item.like_count || 0) + 1,
              }
            : item
        );
      }
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute()) return;

      if (!wasLiked && err && err.status === 409) {
        posts = posts.map((item) =>
          item.id === post.id ? { ...item, liked_by_me: true } : item
        );
        API.showToast('You have already liked this post.', 'info');
        renderFeed();
        return;
      }

      if (wasLiked && err && err.status === 404) {
        posts = posts.map((item) =>
          item.id === post.id ? { ...item, liked_by_me: false } : item
        );
        API.showToast('Like was already removed.', 'info');
        renderFeed();
        return;
      }

      if (!wasLiked && err && err.status === 404) {
        posts = posts.filter((item) => item.id !== post.id);
        offset = Math.max(0, offset - 1);
        API.showToast('This post no longer exists.', 'error');
        renderFeed();
        return;
      }

      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to update like right now.';
      API.showToast(msg, 'error');
      likeBtn.disabled = false;
    } finally {
      likingIds.delete(post.id);
    }
  };

  const handleDeletePost = async (post, deleteBtn) => {
    if (deletingIds.has(post.id)) return;
    deletingIds.add(post.id);
    deleteBtn.disabled = true;
    deleteBtn.textContent = 'Deleting...';

    try {
      await API.deletePost(post.id);
      if (!_isOnFeedRoute()) return;
      posts = posts.filter((item) => item.id !== post.id);
      offset = Math.max(0, offset - 1);
      API.showToast('Post deleted.', 'success');
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute()) return;
      if (err && err.status === 404) {
        posts = posts.filter((item) => item.id !== post.id);
        offset = Math.max(0, offset - 1);
        API.showToast('This post was already deleted.', 'info');
        renderFeed();
        return;
      }
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to delete post.';
      API.showToast(msg, 'error');
      deleteBtn.disabled = false;
      deleteBtn.textContent = 'Delete';
    } finally {
      deletingIds.delete(post.id);
    }
  };

  const createPostCard = (post) => {
    const card = createElement('div', 'post-card');

    const author = post.author && typeof post.author === 'object' ? post.author : null;
    const authorName =
      author && typeof author.display_name === 'string' && author.display_name.trim()
        ? author.display_name.trim()
        : 'User';
    const authorUsername =
      author && typeof author.username === 'string' && author.username.trim()
        ? author.username.trim()
        : '';

    // Header: avatar + name/handle + timestamp
    const header = createElement('div', 'post-header');
    const avatarEl = createElement('div', 'post-avatar');

    if (author && _isSafeFeedAvatarUrl(author.avatar_url)) {
      const img = createElement('img', 'post-avatar-img', '', {
        src: author.avatar_url.trim(),
        alt: authorName,
      });
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:50%;';
      img.onerror = () => {
        img.onerror = null;
        avatarEl.textContent = authorName[0].toUpperCase();
      };
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = authorName[0].toUpperCase();
    }

    const meta = createElement('div', 'post-meta');
    const metaTop = createElement('div', 'post-meta-top');

    metaTop.appendChild(createElement('span', 'post-author-name', authorName));
    if (authorUsername) {
      metaTop.appendChild(createElement('span', 'post-author-handle', `@${authorUsername}`));
    }

    const timeLabel =
      post.updated_at && post.updated_at !== post.created_at
        ? `${_formatPostDate(post.created_at)} (edited)`
        : _formatPostDate(post.created_at);
    metaTop.appendChild(createElement('span', 'post-timestamp', timeLabel));

    meta.appendChild(metaTop);
    header.appendChild(avatarEl);
    header.appendChild(meta);

    // Content (rendered strictly via textContent)
    const content = createElement('p', 'post-content', post.content);

    // Actions
    const actions = createElement('div', 'post-actions');
    const likeCount = typeof post.like_count === 'number' ? post.like_count : 0;
    const isLiked = Boolean(post.liked_by_me);

    const likeBtn = createElement(
      'button',
      isLiked ? 'post-action post-action--liked' : 'post-action',
      `${isLiked ? '❤️' : '👍'} ${likeCount}`,
      {
        type: 'button',
        'data-action': 'like',
        'aria-pressed': isLiked ? 'true' : 'false',
      }
    );
    likeBtn.onclick = () => handleToggleLike(post, likeBtn);
    actions.appendChild(likeBtn);

    // Ownership controls (presentation only; backend RLS enforces authorization)
    const currentUserId = getCurrentUserId();
    const isOwn = Boolean(currentUserId && author && author.id === currentUserId);
    if (isOwn) {
      const editBtn = createElement('button', 'post-action', 'Edit', {
        type: 'button',
        'data-action': 'edit',
      });
      editBtn.onclick = () => openPostModal(post);

      const deleteBtn = createElement('button', 'post-action', 'Delete', {
        type: 'button',
        'data-action': 'delete',
      });
      deleteBtn.style.color = 'var(--danger)';
      deleteBtn.onclick = () => handleDeletePost(post, deleteBtn);

      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
    }

    card.appendChild(header);
    card.appendChild(content);
    card.appendChild(actions);

    return card;
  };

  const renderFooter = () => {
    feedFooter.textContent = '';
    if (posts.length === 0) return;

    if (hasMore) {
      feedFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary mb-2',
          `Showing ${posts.length} loaded posts.`
        )
      );
      const loadMoreBtn = SecondaryButton(
        isLoadingMore ? 'Loading...' : 'Load More',
        () => loadMore()
      );
      loadMoreBtn.type = 'button';
      loadMoreBtn.disabled = isLoadingMore;
      feedFooter.appendChild(loadMoreBtn);
    } else {
      feedFooter.appendChild(
        createElement(
          'p',
          'text-xs text-secondary',
          `Showing all ${posts.length} loaded ${posts.length === 1 ? 'post' : 'posts'}.`
        )
      );
    }
  };

  const renderFeed = () => {
    feedGrid.textContent = '';

    if (posts.length === 0) {
      const emptyCard = Card('', 'card text-center');
      emptyCard.style.gridColumn = '1 / -1';
      emptyCard.appendChild(
        createElement(
          'p',
          'text-secondary mb-3',
          'No community posts yet. Start a conversation!'
        )
      );
      const firstPostBtn = PrimaryButton('Create First Post', () => openPostModal(null));
      firstPostBtn.type = 'button';
      emptyCard.appendChild(firstPostBtn);
      feedGrid.appendChild(emptyCard);
      feedFooter.textContent = '';
      return;
    }

    posts.forEach((post) => {
      feedGrid.appendChild(createPostCard(post));
    });

    renderFooter();
  };

  const renderLoading = () => {
    feedGrid.textContent = '';
    feedFooter.textContent = '';
    const wrapper = createElement('div', 'loader-container flex-col gap-3');
    wrapper.style.gridColumn = '1 / -1';
    wrapper.appendChild(Loader());
    wrapper.appendChild(createElement('p', 'text-secondary', 'Loading community feed...'));
    feedGrid.appendChild(wrapper);
  };

  const renderError = (message) => {
    feedGrid.textContent = '';
    feedFooter.textContent = '';
    const errCard = Card('', 'card text-center');
    errCard.style.gridColumn = '1 / -1';
    errCard.appendChild(createElement('h3', 'mb-2', 'Unable to Load Feed'));
    errCard.appendChild(
      createElement(
        'p',
        'text-secondary mb-4',
        message || 'We could not load the community feed. Please try again.'
      )
    );
    const retryBtn = PrimaryButton('Retry', () => loadFeed());
    retryBtn.type = 'button';
    errCard.appendChild(retryBtn);
    feedGrid.appendChild(errCard);
  };

  const openPostModal = (post = null) => {
    const isEdit = Boolean(post && post.id);
    const overlay = createElement('div', 'modal-overlay');
    const modal = createElement('div', 'modal');

    const handleRouteChange = () => {
      closeModal();
    };

    const closeModal = () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('hashchange', handleRouteChange);
      }
      overlay.remove();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', handleRouteChange);
    }

    const user = Storage.getUser();
    const handleText =
      user && typeof user.username === 'string' && user.username.trim()
        ? `@${user.username.trim()}`
        : 'You';

    const modalHeader = createElement('div', 'modal-header');
    modalHeader.appendChild(
      createElement(
        'span',
        'modal-header-user',
        isEdit ? `Edit Post (${handleText})` : handleText
      )
    );
    const closeBtn = createElement('button', 'modal-close', '×', {
      type: 'button',
      'aria-label': 'Close post modal',
    });
    closeBtn.onclick = () => closeModal();
    modalHeader.appendChild(closeBtn);

    const modalBody = createElement('div', 'modal-body');
    const form = createElement('form', '');
    form.noValidate = true;

    const initialContent = isEdit && typeof post.content === 'string' ? post.content : '';
    const counterLabel = createElement(
      'label',
      'form-label',
      `Post (${initialContent.length}/${MAX_POST_CONTENT_LENGTH})`,
      { for: 'post-content-input' }
    );
    const textarea = createElement('textarea', 'form-textarea w-full', '', {
      id: 'post-content-input',
      placeholder: 'Start a conversation...',
      rows: '6',
    });
    textarea.style.minHeight = '160px';
    textarea.value = initialContent;
    textarea.oninput = () => {
      counterLabel.textContent = `Post (${textarea.value.length}/${MAX_POST_CONTENT_LENGTH})`;
    };

    const errorEl = createElement('p', 'hidden', '');
    errorEl.style.cssText = 'color:var(--danger);font-size:0.85rem;margin:0.5rem 0;';

    const setError = (msg) => {
      if (!msg) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
        return;
      }
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    };

    const actionsRow = createElement('div', 'flex justify-end gap-2 mt-4');
    const cancelBtn = SecondaryButton('Cancel', () => closeModal());
    cancelBtn.type = 'button';
    const submitBtn = createElement(
      'button',
      'btn btn-primary',
      isEdit ? 'Save Changes' : 'Post',
      { type: 'submit' }
    );
    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(submitBtn);

    let isSaving = false;

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (isSaving) return;

      setError('');

      const rawContent = textarea.value;
      if (!rawContent.trim()) {
        const msg = 'Post content cannot be blank.';
        setError(msg);
        API.showToast(msg, 'error');
        return;
      }
      if (rawContent.length > MAX_POST_CONTENT_LENGTH) {
        const msg = `Post content must be at most ${MAX_POST_CONTENT_LENGTH} characters.`;
        setError(msg);
        API.showToast(msg, 'error');
        return;
      }

      if (isEdit) {
        if (rawContent === post.content) {
          API.showToast('No changes to save.', 'info');
          closeModal();
          return;
        }

        isSaving = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';

        try {
          const updated = await API.updatePost(post.id, { content: rawContent });
          if (!_isOnFeedRoute()) {
            closeModal();
            return;
          }
          if (!updated || !updated.id) {
            throw new APIError('Unexpected response while updating post.', { status: 502 });
          }
          feedRequestSeq += 1;
          posts = posts.map((item) => (item.id === updated.id ? updated : item));
          API.showToast('Post updated!', 'success');
          closeModal();
          renderFeed();
        } catch (err) {
          if (err && err.status === 401) {
            closeModal();
            return;
          }
          if (!_isOnFeedRoute()) {
            closeModal();
            return;
          }
          if (err && err.status === 404) {
            posts = posts.filter((item) => item.id !== post.id);
            offset = Math.max(0, offset - 1);
            API.showToast('This post no longer exists.', 'error');
            closeModal();
            renderFeed();
            return;
          }
          const msg =
            err && typeof err.message === 'string' && err.message
              ? err.message
              : 'Unable to update post.';
          setError(msg);
          API.showToast(msg, 'error');
          isSaving = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Save Changes';
        }
        return;
      }

      // Create post
      isSaving = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Posting...';

      try {
        const created = await API.createPost({ content: rawContent });
        if (!_isOnFeedRoute()) {
          closeModal();
          return;
        }
        if (!created || !created.id) {
          throw new APIError('Unexpected response while creating post.', { status: 502 });
        }
        feedRequestSeq += 1;
        posts = [created, ...posts.filter((item) => item.id !== created.id)];
        offset += 1;
        API.showToast('Posted!', 'success');
        closeModal();
        renderFeed();
      } catch (err) {
        if (err && err.status === 401) {
          closeModal();
          return;
        }
        if (!_isOnFeedRoute()) {
          closeModal();
          return;
        }
        const msg =
          err && typeof err.message === 'string' && err.message
            ? err.message
            : 'Unable to publish post.';
        setError(msg);
        API.showToast(msg, 'error');
        isSaving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Post';
      }
    };

    form.appendChild(counterLabel);
    form.appendChild(textarea);
    form.appendChild(errorEl);
    form.appendChild(actionsRow);
    modalBody.appendChild(form);

    modal.appendChild(modalHeader);
    modal.appendChild(modalBody);
    overlay.appendChild(modal);
    overlay.onclick = (e) => {
      if (e.target === overlay) closeModal();
    };
    document.body.appendChild(overlay);

    if (typeof textarea.focus === 'function') {
      textarea.focus();
    }
  };

  const loadFeed = async () => {
    if (isLoadingFeed) return;
    isLoadingFeed = true;
    const reqSeq = ++feedRequestSeq;
    renderLoading();

    try {
      const data = await API.listPosts({ limit: FEED_PAGE_SIZE, offset: 0 });
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected feed response.', { status: 502 });
      }
      posts = data;
      offset = data.length;
      hasMore = data.length === FEED_PAGE_SIZE;
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load community feed.';
      API.showToast(msg, 'error');
      renderError(msg);
    } finally {
      isLoadingFeed = false;
    }
  };

  const loadMore = async () => {
    if (isLoadingMore || isLoadingFeed || !hasMore) return;
    isLoadingMore = true;
    const reqSeq = ++feedRequestSeq;
    renderFooter();

    try {
      const data = await API.listPosts({ limit: FEED_PAGE_SIZE, offset });
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      if (!Array.isArray(data)) {
        throw new APIError('Unexpected feed response.', { status: 502 });
      }
      const existingIds = new Set(posts.map((p) => p.id));
      const uniqueNew = data.filter((p) => p && p.id && !existingIds.has(p.id));
      posts = [...posts, ...uniqueNew];
      offset += data.length;
      hasMore = data.length === FEED_PAGE_SIZE;
      renderFeed();
    } catch (err) {
      if (err && err.status === 401) return;
      if (!_isOnFeedRoute() || reqSeq !== feedRequestSeq) return;
      const msg =
        err && typeof err.message === 'string' && err.message
          ? err.message
          : 'Unable to load more posts.';
      API.showToast(msg, 'error');
      renderFooter();
    } finally {
      isLoadingMore = false;
      if (_isOnFeedRoute() && !isLoadingFeed) {
        renderFooter();
      }
    }
  };

  loadFeed();
  return container;
}

Router.register('/', HomePage);
Router.register('/home', HomePage);
