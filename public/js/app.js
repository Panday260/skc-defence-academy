// =========================================================
// SKC DEFENCE ACADEMY - MAIN APPLICATION CONTROLLER
// Complete SPA Logic: Navigation, Slideshow, Auth, Checkout, Admin
// =========================================================

const App = {
  state: {
    academy: {},
    user: null,
    courses: [],
    freeTests: [],
    paidTestSeries: [],
    selectedPtsCategory: 'Airforce',
    ebooks: [],
    pyqs: [],
    syllabus: [],
    phase2Batches: [],
    srtScenarios: [],
    currentAffairs: { batchInfo: {}, months: [], weekly: [], monthly: [] },
    caActiveSection: 'weekly',
    caSelectedMonth: null,
    selections: [],
    users: [],
    orders: [],
    activeView: 'home',
    selectedPyqCategory: 'all',
    selectedSyllabusCategory: 'all',
    selectedFreeTestCategory: 'all',
    selectedPaidCourseCategory: 'all',
    selectedCaCategory: 'all',
    courseViewActiveFolders: {},
    activePhase2BatchId: 'phase2_1',
    activePhase2Folder: 'srt-mocks',
    activeCourseId: 'course_1',
    activeCourseFolder: 'videos',
    slideshowIndex: 0,
    slideshowInterval: null,
    digitalBoardMode: false,
    selectedPdfPreview: null
  },

  async init() {
    this.bindEvents();
    await this.fetchAppData();
    this.restoreSession();
    this.initSlideshow();

    // Direct page link: clean URL (/paid-courses) or legacy hash (#paid-courses)
    try { window.history.scrollRestoration = 'manual'; } catch (_) {}
    this.state.activeView = this.resolveInitialView();

    this.renderActiveView();
  },

  // 1. Fetch initial data from backend API
  async fetchAppData() {
    try {
      const [acadRes, crsRes, ftRes, ptsRes, ebRes, pyqRes, sylRes, p2Res, caRes, selRes, ordRes] = await Promise.all([
        fetch('/api/academy').then(r => r.json()),
        fetch('/api/courses').then(r => r.json()),
        fetch('/api/free-tests').then(r => r.json()),
        fetch('/api/paid-test-series').then(r => r.json()),
        fetch('/api/ebooks').then(r => r.json()),
        fetch('/api/pyqs').then(r => r.json()),
        fetch('/api/syllabus').then(r => r.json()),
        fetch('/api/phase2').then(r => r.json()),
        fetch('/api/current-affairs').then(r => r.json()),
        fetch('/api/selections').then(r => r.json()),
        fetch('/api/orders?t=' + Date.now()).then(r => r.json()).catch(() => ({ success: false }))
      ]);

      if (acadRes.success) this.state.academy = acadRes.data;
      if (crsRes.success) this.state.courses = crsRes.data;
      if (ftRes.success) this.state.freeTests = ftRes.data;
      if (ptsRes.success) this.state.paidTestSeries = ptsRes.data;
      if (ebRes.success) this.state.ebooks = ebRes.data;
      if (pyqRes.success) this.state.pyqs = pyqRes.data;
      if (sylRes.success) this.state.syllabus = sylRes.data;
      if (ordRes && ordRes.success) {
        this.state.orders = ordRes.data || [];
        const pending = (this.state.orders || []).filter(o => o.status === 'PENDING_APPROVAL');
        const badge = document.getElementById('admin-pending-badge');
        if (badge) {
          badge.innerText = pending.length;
          badge.style.display = pending.length > 0 ? 'inline-block' : 'none';
        }
      }
      if (p2Res.success) {
        this.state.phase2Batches = p2Res.batches || [];
        this.state.srtScenarios = p2Res.srtScenarios || [];

        // Clear any old stale client-side cache so server DB is always sole source of truth
        try { localStorage.removeItem('skc_permanent_phase2'); } catch(e) {}
      }
      if (caRes.success) this.state.currentAffairs = caRes.data;
      if (selRes.success) this.state.selections = selRes.data;

      this.renderBrandInfo();
      this.renderOurSelectionsSlideshow();
    } catch (err) {
      console.error('Error fetching data:', err);
    }
  },

  // 2. User Session & Onboarding Management
  restoreSession() {
    const saved = localStorage.getItem('skc_active_user');
    if (saved) {
      try {
        this.state.user = JSON.parse(saved);
        // Security sanity check: non-admin users cannot have admin role without valid pin
        if (this.state.user && this.state.user.role === 'admin') {
          const pin = localStorage.getItem('skc_admin_pin');
          if (!pin || pin.toLowerCase() !== 'skcadmin2026') {
            this.state.user.role = 'student';
            localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
            localStorage.removeItem('skc_admin_pin');
          }
        }
      } catch (e) {
        this.state.user = null;
      }
    }
    const savedExam = localStorage.getItem('skc_target_exam');
    if (savedExam) {
      this.state.targetExam = savedExam;
    }

    this.updateUserUI();
    this.applyTargetExamFilter();

  },

  getAdminPin() {
    if (this.state.user && this.state.user.role === 'admin') {
      return localStorage.getItem('skc_admin_pin') || this.state.user.adminPin || '';
    }
    return '';
  },


  // Large files cannot pass through a Vercel function (4.5MB body limit),
  // so upload them browser -> Vercel Blob directly and send the save route
  // the resulting URL instead. Small files keep the normal form upload.
  // If direct upload is unavailable (local/Render), files stay in the form
  // and the server handles them as before.
  async prepareLargeUploads(formData) {
    const LIMIT = 3.5 * 1024 * 1024;
    const entries = [...formData.entries()].filter(([, v]) => v instanceof File && v.size > 0);
    let total = entries.reduce((sum, [, f]) => sum + f.size, 0);
    if (total <= LIMIT) return;
    let uploadFn = null;
    for (const [field, file] of entries.sort((a, b) => b[1].size - a[1].size)) {
      if (total <= LIMIT) break;
      if (!uploadFn) {
        try {
          const mod = await import('https://esm.sh/@vercel/blob@3.0.1/client');
          uploadFn = mod.upload;
        } catch (e) {
          console.warn('Blob client unavailable, using form upload:', e.message);
          return;
        }
      }
      const ext = (file.name.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
      const folder = ext === '.html' || ext === '.htm' ? 'quizzes'
        : ext === '.pdf' || file.type === 'application/pdf' ? 'pdfs' : 'selections';
      const pathname = `uploads/${folder}/${field}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
      let blob;
      try {
        blob = await uploadFn(pathname, file, {
          access: 'public',
          handleUploadUrl: '/api/upload/client-token',
          headers: { 'x-admin-pin': this.getAdminPin() },
          multipart: file.size > 20 * 1024 * 1024,
        });
      } catch (e) {
        // Direct upload unavailable (e.g. local/Render without Blob):
        // keep the file in the form; the server handles it as before.
        console.warn('Direct upload unavailable, using form upload:', e.message);
        return;
      }
      formData.delete(field);
      formData.append(field + 'Url', blob.url);
      formData.append(field + 'Name', file.name);
      formData.append(field + 'Size', String(file.size));
      total -= file.size;
    }
  },

  updateUserUI() {
    const userContainer = document.getElementById('user-header-area');
    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');

    // Securely toggle all admin-only buttons and controls across the DOM
    document.querySelectorAll('.admin-only-btn, .admin-only-control').forEach(el => {
      el.style.display = isAdmin ? 'inline-flex' : 'none';
    });

    if (!userContainer) return;

    if (this.state.user) {
      if (isAdmin) {
        // Only visible when logged in with secret admin code
        userContainer.innerHTML = `
          <div style="display:flex; align-items:center; gap:0.5rem;">
            <button class="btn btn-primary" style="background:#dc2626; border:none; padding:0.4rem 0.85rem; font-size:0.82rem; font-weight:800; border-radius:6px; box-shadow:0 2px 8px rgba(220,38,38,0.4);" onclick="App.navigateTo('admin-panel')">
              🛡️ Admin Panel
            </button>
            <button class="btn btn-outline" style="padding:0.4rem 0.65rem; font-size:0.75rem; border-color:#94a3b8; color:#cbd5e1;" onclick="App.logout()">
              Logout
            </button>
          </div>
        `;
      } else {
        // Normal student view: only their name/initials, no admin buttons
        userContainer.innerHTML = `
          <div style="display:flex; align-items:center; gap:0.4rem;">
            <div class="user-profile-badge" onclick="App.openOnboardingModal()" title="Click to view details or change target exam">
              <div class="user-avatar-circle" style="background:#10b981; color:#fff;">${(this.state.user.name || 'S').charAt(0).toUpperCase()}</div>
              <span class="user-name-text">${(this.state.user.name || 'Student').split(' ')[0]}</span>
              <span class="user-role-badge" style="background:#10b981;">STUDENT</span>
            </div>
            <button class="btn btn-outline" style="padding:0.35rem 0.55rem; font-size:0.75rem; border-color:#cbd5e1; color:#94a3b8;" onclick="App.logout()" title="Logout / Switch Account">
              Logout
            </button>
          </div>
        `;
      }
    } else {
      userContainer.innerHTML = `
        <button class="btn btn-primary" onclick="App.openLoginModal()">
          Student Login
        </button>
      `;
    }
  },

  openOnboardingModal() {
    // Target exam change / profile: login page ka Create Account form,
    // existing details bhare hue (process wahi purana /api/users/auth).
    this._loginForceForm = true;
    this.openLoginModal('create');
  },

  openLoginModal(tab) {
    // Purane saare call sites (header, checkout/access guard, target exam)
    // ab popup ki jagah /login page kholte hain. Jahan se aaye, login ke
    // baad wahi page wapas khulega.
    if (this.state.activeView && this.state.activeView !== 'login') {
      this._loginReturnView = this.state.activeView;
    }
    this._loginTab = tab === 'create' ? 'create' : 'signin';
    if (this.state.activeView === 'login') {
      this.renderLoginPage();
    } else {
      this.navigateTo('login');
    }
  },

  switchLoginTab(tab) {
    this._loginTab = tab === 'create' ? 'create' : 'signin';
    this._loginForceForm = true;
    this.renderLoginPage();
  },

  showLoginError(mode, message) {
    const box = document.getElementById('login-error-' + mode);
    if (box) {
      box.textContent = message || '';
      box.hidden = !message;
    }
  },

  indianStates: ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'],
  fillStateSelects() {
    ['auth-signin-state','auth-state-select'].forEach(id => {
      const el = document.getElementById(id);
      if (!el || el.options.length > 1) return;
      this.indianStates.forEach(st => { const o=document.createElement('option'); o.value=st; o.textContent=st; el.appendChild(o); });
    });
    const saved = (this.state.user && this.state.user.state) || localStorage.getItem('skc_student_state') || '';
    if (saved) ['auth-signin-state','auth-state-select'].forEach(id => { const el=document.getElementById(id); if (el) el.value=saved; });
  },

  renderLoginPage() {
    this.fillStateSelects();
    const already = document.getElementById('login-already');
    const forms = document.getElementById('login-forms');
    if (!already || !forms) return;
    const user = this.state.user;
    if (user && !this._loginForceForm) {
      forms.hidden = true;
      already.hidden = false;
      const first = String(user.name || 'Student').split(' ')[0];
      already.innerHTML = `
        <div class="login-already-avatar">${String(user.name || 'S').charAt(0).toUpperCase()}</div>
        <h3>Welcome back, ${first}!</h3>
        <p>Aap pehle se login ho. Target Exam: <strong>${this.getExamLabel(this.state.targetExam || user.targetExam || 'airforce')}</strong></p>
        <button type="button" class="login-submit" onclick="App.navigateTo('home')">Go to Home</button>
        <button type="button" class="login-secondary" onclick="App.navigateTo('my-courses')">My Library</button>
        <button type="button" class="login-secondary" onclick="App.openOnboardingModal()">Change Target Exam</button>
        <button type="button" class="login-logout" onclick="App.logout()">Logout</button>`;
      return;
    }
    already.hidden = true;
    forms.hidden = false;
    const tab = this._loginTab === 'create' ? 'create' : 'signin';
    const signinForm = document.getElementById('login-form-signin');
    const createForm = document.getElementById('login-form-create');
    const signinTab = document.getElementById('login-tab-signin');
    const createTab = document.getElementById('login-tab-create');
    if (signinForm) signinForm.hidden = tab !== 'signin';
    if (createForm) createForm.hidden = tab !== 'create';
    if (signinTab) { signinTab.classList.toggle('active', tab === 'signin'); signinTab.setAttribute('aria-selected', tab === 'signin'); }
    if (createTab) { createTab.classList.toggle('active', tab === 'create'); createTab.setAttribute('aria-selected', tab === 'create'); }
    this.showLoginError('signin', '');
    this.showLoginError('create', '');
    // Existing student (target exam change) ke details pehle se bhare rahein
    if (user && user.role !== 'admin') {
      const set = (id, val) => { const el = document.getElementById(id); if (el && val) el.value = val; };
      set('auth-signin-name', user.name); set('auth-signin-phone', user.phone);
      set('auth-name-input', user.name); set('auth-phone-input', user.phone);
      const examSelect = document.getElementById('auth-exam-select');
      if (examSelect && this.state.targetExam) examSelect.value = this.state.targetExam;
    }
  },

  afterLoginNavigate() {
    this._loginForceForm = false;
    const back = this._loginReturnView;
    this._loginReturnView = null;
    this.navigateTo(back && back !== 'login' && this.routePaths[back] ? back : 'home');
  },

  async handleUserAuthSubmit(e, mode) {
    if (e) e.preventDefault();
    mode = mode === 'create' ? 'create' : 'signin';
    if (this._authSubmitting) return;
    const nameInput = document.getElementById(mode === 'create' ? 'auth-name-input' : 'auth-signin-name');
    const phoneInput = document.getElementById(mode === 'create' ? 'auth-phone-input' : 'auth-signin-phone');
    const examSelect = document.getElementById('auth-exam-select');
    const stateSelect = document.getElementById(mode === 'create' ? 'auth-state-select' : 'auth-signin-state');
    const studentState = stateSelect ? stateSelect.value : '';
    const submitBtn = document.getElementById('login-submit-' + mode);

    const rawName = nameInput ? nameInput.value.trim() : '';
    const phoneRaw = phoneInput ? phoneInput.value.trim() : '';
    let phoneDigits = phoneRaw.replace(/\D/g, '');
    if (phoneDigits.length === 12 && phoneDigits.startsWith('91')) phoneDigits = phoneDigits.slice(2);
    const phone = phoneDigits;
    const targetExam = mode === 'create'
      ? (examSelect ? examSelect.value : 'airforce')
      : (this.state.targetExam || (examSelect ? examSelect.value : 'airforce'));
    this.showLoginError(mode, '');

    if (!rawName || rawName.length < 2) {
      this.showLoginError(mode, 'Please enter your full name / कृपया अपना पूरा नाम दर्ज करें.');
      if (nameInput) nameInput.focus();
      return;
    }

    // SECRET ADMIN VERIFICATION:
    // If the name entered is "skcadmin2026", grant full admin permissions immediately!
    if (rawName.toLowerCase() === 'skcadmin2026') {
      this.state.user = {
        id: 'usr_admin',
        name: 'SKC Admin',
        phone: '9876543210',
        email: 'Skcdefenceacademy@gmail.com',
        role: 'admin',
        adminPin: 'skcadmin2026',
        purchasedCourses: ['course_1', 'course_2', 'course_3', 'phase2_1', 'phase2_2', 'ebook_1'],
        purchasedTests: ['pts_airforce', 'pts_navy', 'pts_icg', 'pts_army']
      };
      localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
      localStorage.setItem('skc_admin_pin', 'skcadmin2026');
      this._loginForceForm = false;
      this.updateUserUI();
      this.navigateTo('admin-panel');
      return;
    }

    if (!studentState) {
      this.showLoginError(mode, 'Apna State chuno — isse tumhari State Rank banti hai / Please select your state.');
      if (stateSelect) stateSelect.focus();
      return;
    }
    // Normal Student Registration / Login
    if (phone.length !== 10) {
      this.showLoginError(mode, 'Sahi 10-digit mobile number dalo / Please enter your 10-digit mobile number.');
      if (phoneInput) phoneInput.focus();
      return;
    }
    this._authSubmitting = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = mode === 'create' ? 'Account ban raha hai...' : 'Sign in ho raha hai...'; }

    try {
      const res = await fetch('/api/users/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: rawName, phone, targetExam, state: studentState })
      }).then(r => r.json());

      if (res.success && res.user) {
        this.state.user = res.user;
        if (!this.state.user.state) this.state.user.state = studentState;
        localStorage.setItem('skc_student_state', this.state.user.state || studentState);
        this.state.targetExam = targetExam;
        localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
        localStorage.setItem('skc_target_exam', targetExam);
        localStorage.removeItem('skc_admin_pin');

        this.updateUserUI();
        this.applyTargetExamFilter();
        this.afterLoginNavigate();
      } else {
        this.showLoginError(mode, (res && res.message) || 'Login nahi ho paya. Naam aur mobile number check karke dobara try karo.');
      }
    } catch (err) {
      console.error('Auth error:', err);
      this.state.user = { id: 'usr_' + Date.now(), name: rawName, phone, role: 'student', targetExam };
      this.state.targetExam = targetExam;
      localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
      localStorage.setItem('skc_target_exam', targetExam);
      this.updateUserUI();
      this.applyTargetExamFilter();
      this.afterLoginNavigate();
    } finally {
      this._authSubmitting = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = mode === 'create' ? 'Create Account' : 'Sign In'; }
    }
  },

  logout() {
    if (confirm('Are you sure you want to log out?')) {
      localStorage.removeItem('skc_active_user');
      localStorage.removeItem('skc_admin_pin');
      this.state.user = null;
      this._loginReturnView = null;
      this._loginForceForm = false;
      this._loginTab = 'signin';
      this.updateUserUI();
      this.navigateTo('login');
    }
  },

  getExamLabel(key) {
    const map = {
      'airforce': 'Indian Airforce (Agniveer Vayu)',
      'phase2': 'Airforce Phase-II (GD & SRT Special)',
      'navy': 'Indian Navy (SSR / MR)',
      'army': 'Indian Army (Agniveer GD / Tech)',
      'icg': 'Indian Coast Guard (ICG Navik)'
    };
    return map[key] || 'Indian Airforce (Agniveer Vayu)';
  },

  applyTargetExamFilter() {
    const exam = this.state.targetExam || 'airforce';
    const bar = document.getElementById('target-exam-bar');
    const label = document.getElementById('target-exam-label');
    if (bar && label) {
      label.innerText = this.getExamLabel(exam);
      bar.style.display = 'flex';
    }
  },

  // Batch Permission & Access Control Helpers
  hasBatchAccess(batchId) {
    if (!batchId) return false;
    if (batchId === 'phase2_gd_yt') return true; // Free YouTube GD classes open to all registered students
    const user = this.state.user;
    if (!user) return false;
    if (user.role === 'admin') return true;
    const purchased = user.purchasedCourses || [];
    if (purchased.includes(batchId)) return true;
    // Flagship GD+SRT batch (phase2_1) includes phase2_2 as well
    if (batchId === 'phase2_2' && purchased.includes('phase2_1')) return true;
    // Current Affairs Special Batch (₹99 Batch)
    if ((batchId === 'ca_batch' || batchId === 'ca_99') && (purchased.includes('ca_batch') || purchased.includes('ca_99'))) return true;
    return false;
  },

  isBatchPendingApproval(batchId) {
    if (!batchId || batchId === 'phase2_gd_yt') return false;
    const user = this.state.user;
    if (!user || user.role === 'admin') return false;
    const pending = user.pendingBatches || [];
    const hasPendingInUser = pending.some(p => (typeof p === 'string' ? p === batchId : p.itemId === batchId));
    if (hasPendingInUser) return true;

    const orders = this.state.orders || [];
    const hasPendingOrder = orders.some(o => 
      (o.status === 'PENDING_APPROVAL') &&
      (o.itemId === batchId) &&
      (o.userId === user.id || (user.phone && o.studentPhone === user.phone))
    );
    return hasPendingOrder;
  },

  // 3. Navigation between Views (clean URLs, Selection Clear style process)
  routePaths: {
    'home': '/',
    'current-affairs': '/current-affairs',
    'paid-courses': '/paid-courses',
    'free-test-series': '/free-test-series',
    'our-selections': '/our-selections',
    'paid-test-series': '/paid-test-series',
    'ebooks': '/ebooks',
    'pyq-pdfs': '/pyq-pdfs',
    'syllabus': '/syllabus',
    'social-links': '/social-links',
    'phase2': '/phase2',
    'my-courses': '/my-courses',
    'admin-panel': '/admin-panel',
    'course-classroom': '/course-classroom',
    'phase2-classroom': '/phase2-classroom',
    'quiz-portal': '/quiz-portal',
    'test-viewport': '/test-viewport',
    'srt-viewport': '/srt-viewport',
    'login': '/login'
  },

  pageTitles: {
    'home': 'SKC DEFENCE ACADEMY | Official Portal - IAF, Navy, Army, ICG',
    'current-affairs': 'Current Affairs | SKC Defence Academy',
    'paid-courses': 'Paid Courses | SKC Defence Academy',
    'free-test-series': 'Free Test Series | SKC Defence Academy',
    'our-selections': 'Our Selections | SKC Defence Academy',
    'paid-test-series': 'Paid Test Series | SKC Defence Academy',
    'ebooks': 'E-Books | SKC Defence Academy',
    'pyq-pdfs': 'PYQ PDFs | SKC Defence Academy',
    'syllabus': 'Syllabus | SKC Defence Academy',
    'social-links': 'Social Links | SKC Defence Academy',
    'phase2': 'Phase-II (GD & SRT) | SKC Defence Academy',
    'my-courses': 'My Library | SKC Defence Academy',
    'admin-panel': 'Admin Panel | SKC Defence Academy',
    'course-classroom': 'Course Classroom | SKC Defence Academy',
    'phase2-classroom': 'Phase-II Classroom | SKC Defence Academy',
    'quiz-portal': 'Quiz Portal | SKC Defence Academy',
    'test-viewport': 'CBT Test | SKC Defence Academy',
    'srt-viewport': 'SRT Simulator | SKC Defence Academy',
    'login': 'Student Login | SKC Defence Academy'
  },

  // Internal screens need in-session state (selected course/batch, running
  // test). On a direct open/refresh without that state they land on their
  // parent page instead of a blank or wrong screen.
  internalParentViews: {
    'course-classroom': 'paid-courses',
    'phase2-classroom': 'phase2',
    'quiz-portal': 'phase2',
    'test-viewport': 'free-test-series',
    'srt-viewport': 'phase2'
  },

  pathForView(viewName) {
    return this.routePaths[viewName] || '/';
  },

  viewForPath(pathname) {
    const clean = (pathname || '/').replace(/\/+$/, '') || '/';
    if (clean === '/' || clean === '/home') return 'home';
    const name = clean.slice(1);
    return this.routePaths[name] ? name : null;
  },

  isInternalViewReady(viewName) {
    const visited = this._sessionViews || {};
    if (viewName === 'course-classroom') return !!visited['course-classroom'];
    if (viewName === 'phase2-classroom') return !!visited['phase2-classroom'];
    if (viewName === 'quiz-portal') return !!((this.quizState && this.quizState.quiz) || this.cbtMockState);
    if (viewName === 'test-viewport') return !!window.cbtEngineInstance;
    if (viewName === 'srt-viewport') return !!window.srtEngineInstance;
    return true;
  },

  resolveView(viewName) {
    if (this.internalParentViews[viewName] && !this.isInternalViewReady(viewName)) {
      return this.internalParentViews[viewName];
    }
    return viewName;
  },

  resolveInitialView() {
    const hashView = window.location.hash.replace('#', '').trim();
    let view = null;
    if (hashView && this.routePaths[hashView]) {
      view = hashView; // legacy #paid-courses style link
    } else {
      view = this.viewForPath(window.location.pathname) || 'home';
    }
    view = this.resolveView(view);
    // Canonicalise the address bar (hash -> clean URL, trailing slash,
    // internal-screen refresh -> parent page) without adding a history entry.
    try {
      const canonical = this.pathForView(view) + (window.location.search || '');
      if (window.location.pathname + window.location.search + window.location.hash !== canonical) {
        window.history.replaceState({ view }, '', canonical);
      }
    } catch (_) {}
    return view;
  },

  // Real <a href="/paid-courses"> links: normal click stays in-app,
  // Ctrl/Cmd/middle click opens the clean URL in a new tab like a real page.
  navLink(event, viewName) {
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)) {
      return true;
    }
    if (event) event.preventDefault();
    this.navigateTo(viewName);
    return false;
  },

  toggleMenuDrawer(open) {
    const drawer = document.getElementById('menu-drawer');
    const overlay = document.getElementById('menu-drawer-overlay');
    if (drawer) drawer.classList.toggle('open', !!open);
    if (overlay) overlay.classList.toggle('open', !!open);
    document.body.classList.toggle('drawer-open', !!open);
  },

  updateShellState(viewName) {
    document.title = this.pageTitles[viewName] || this.pageTitles['home'];
    document.body.dataset.view = viewName;

    document.querySelectorAll('[data-nav-view]').forEach(link => {
      const isActive = link.dataset.navView === viewName;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });

    const bottomActiveFor = {
      'paid-test-series': 'free-test-series',
      'course-classroom': 'paid-courses',
      'phase2-classroom': 'phase2',
      'quiz-portal': 'phase2',
      'test-viewport': 'free-test-series',
      'srt-viewport': 'phase2'
    };
    const bottomView = bottomActiveFor[viewName] || viewName;
    document.querySelectorAll('[data-bottom-view]').forEach(link => {
      link.classList.toggle('active', link.dataset.bottomView === bottomView);
    });
    const moreBtn = document.getElementById('mobile-more-btn');
    if (moreBtn) {
      const drawerViews = ['current-affairs', 'paid-test-series', 'ebooks', 'pyq-pdfs',
        'syllabus', 'our-selections', 'social-links', 'my-courses'];
      moreBtn.classList.toggle('active', drawerViews.includes(viewName));
    }

    // Highlight button in 10-button grid if applicable
    document.querySelectorAll('.home-btn-card').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
  },

  navigateTo(viewName, options = {}) {
    const view = this.routePaths[viewName] ? viewName : 'home';
    this.state.activeView = view;
    this._sessionViews = this._sessionViews || {};
    if (!options.fromHistory) this._sessionViews[view] = true;
    this.toggleMenuDrawer(false);
    try {
      const targetPath = this.pathForView(view);
      if (options.replace) {
        window.history.replaceState({ view }, '', targetPath);
      } else if (!options.fromHistory &&
                 (window.location.pathname !== targetPath || window.location.hash)) {
        window.history.pushState({ view }, '', targetPath);
      }
    } catch (_) {}
    window.scrollTo(0, 0);

    // Ping traffic analytics
    try {
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      const sectionLabels = {
        'home': 'Home',
        'current-affairs': 'Current Affairs',
        'phase2': 'Phase-2 (GD & SRT)',
        'free-test-series': 'Free Test Series',
        'paid-courses': 'Paid Courses',
        'paid-test-series': 'Paid Test Series',
        'our-selections': 'Our Selections',
        'ebooks': 'E-Books',
        'pyq-pdfs': 'PYQ Papers',
        'syllabus': 'Syllabus',
        'admin-panel': 'Admin Panel'
      };
      fetch('/api/traffic/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section: sectionLabels[view] || view,
          device: isMobile ? 'Mobile' : 'Desktop'
        })
      }).catch(() => {});
    } catch (_) {}

    this.renderActiveView();
  },

  renderActiveView() {
    const view = this.state.activeView;

    // Toggle view sections
    document.querySelectorAll('.view-section').forEach(sec => {
      sec.classList.remove('active');
    });

    const activeEl = document.getElementById(`view-${view}`);
    if (activeEl) {
      activeEl.classList.add('active');
    }

    // Specific View Renderers
    if (view === 'paid-courses') this.renderPaidCourses();
    if (view === 'course-classroom') this.renderCourseClassroom();
    if (view === 'free-test-series') this.renderFreeTests();
    if (view === 'paid-test-series') this.renderPaidTestSeries();
    if (view === 'ebooks') this.renderEbooks();
    if (view === 'pyq-pdfs') this.renderPyqs();
    if (view === 'syllabus') this.renderSyllabus();
    if (view === 'social-links') this.renderSocialLinks();
    if (view === 'phase2') this.renderPhase2();
    if (view === 'phase2-classroom') this.renderPhase2Classroom();
    if (view === 'quiz-portal') this.renderQuizPortal();
    if (view === 'current-affairs') this.renderCurrentAffairs();
    if (view === 'my-courses') this.renderMyCourses();
    if (view === 'admin-panel') this.renderAdminPanel();
    if (view === 'login') this.renderLoginPage();

    this.updateShellState(view);

    // Ensure all static admin-only buttons are strictly hidden for non-admin users
    this.updateUserUI();
  },

  // 4. Brand & Logo Rendering
  renderBrandInfo() {
    const logoImg = document.getElementById('academy-logo-img');
    if (logoImg) logoImg.src = this.state.academy.logo || '/uploads/logo.png';

    const brandTitle = document.getElementById('academy-brand-title');
    if (brandTitle) brandTitle.innerText = this.state.academy.name || 'SKC DEFENCE ACADEMY';

    const brandTagline = document.getElementById('academy-brand-tagline');
    if (brandTagline) brandTagline.innerText = this.state.academy.tagline || 'IAF • Navy • Army • ICG';
  },

  // 5. OUR SELECTIONS SLIDESHOW CAROUSEL
  // "OUR Selections:-not in whole page we adjust all in slideshow"
  initSlideshow() {
    if (this.state.slideshowInterval) clearInterval(this.state.slideshowInterval);
    this.state.slideshowInterval = setInterval(() => {
      this.slideNext();
    }, 3500);
  },

  slideNext() {
    const total = this.state.selections.length;
    if (total === 0) return;
    const cardsPerView = window.innerWidth < 768 ? 1 : (window.innerWidth < 1024 ? 2 : 4);
    const maxIndex = Math.max(0, total - cardsPerView);
    this.state.slideshowIndex = this.state.slideshowIndex >= maxIndex ? 0 : this.state.slideshowIndex + 1;
    this.updateSlideshowPosition();
  },

  slidePrev() {
    const total = this.state.selections.length;
    if (total === 0) return;
    const cardsPerView = window.innerWidth < 768 ? 1 : (window.innerWidth < 1024 ? 2 : 4);
    const maxIndex = Math.max(0, total - cardsPerView);
    this.state.slideshowIndex = this.state.slideshowIndex <= 0 ? maxIndex : this.state.slideshowIndex - 1;
    this.updateSlideshowPosition();
  },

  updateSlideshowPosition() {
    const track = document.getElementById('selections-carousel-track');
    if (!track) return;
    const cardsPerView = window.innerWidth < 768 ? 1 : (window.innerWidth < 1024 ? 2 : 4);
    const stepPercent = 100 / cardsPerView;
    track.style.transform = `translateX(-${this.state.slideshowIndex * stepPercent}%)`;
  },

  renderOurSelectionsSlideshow() {
    const track = document.getElementById('selections-carousel-track');
    if (!track) return;

    if (!this.state.selections || this.state.selections.length === 0) {
      track.innerHTML = `<div style="padding:2rem; color:#cbd5e1;">Loading selection heroes...</div>`;
      return;
    }

    track.innerHTML = this.state.selections.map((sel, idx) => `
      <div class="selection-slide-card" onclick="App.openSelectionModal(${idx})">
        <div class="selection-img-wrapper">
          <div class="selection-badge-corner">${sel.intake || 'Intake 02/2027'}</div>
          <img src="${sel.image || '/uploads/logo.png'}" alt="${sel.name} - SKC Defence Academy selection" class="selection-photo" loading="lazy" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
        </div>
        <h4>${sel.name}</h4>
        <span class="exam-pill">${sel.exam}</span>
      </div>
    `).join('');
  },

  openSelectionModal(idx) {
    const sel = this.state.selections[idx];
    if (!sel) return;
    const modalBody = document.getElementById('selection-modal-body');
    modalBody.innerHTML = `
      <div style="text-align:center;">
        <img src="${sel.image || '/uploads/logo.png'}" alt="${sel.name} - SKC Defence Academy selection" class="selection-modal-photo" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.display='none'}">
        <h3 style="font-size:1.4rem; color:#0a192f; margin-bottom:0.3rem;">${sel.name}</h3>
        <p style="color:#0284c7; font-weight:700; margin-bottom:0.5rem;">${sel.exam} • ${sel.post || 'Airmen'}</p>
        <div style="background:#f1f5f9; padding:0.6rem 1.25rem; border-radius:8px; display:inline-block; margin-bottom:1rem;">
          <span style="font-size:0.85rem; color:#475569;">Batch / Intake: <strong>${sel.intake}</strong></span>
        </div>
        <p style="font-style:italic; color:#475569; font-size:0.95rem;">"${sel.quote || 'Hard work with SKC Defence Academy makes impossible selections possible!'}"</p>
      </div>
    `;
    this.openModal('selection-modal');
  },

  // 6. Section Renderers

  // 1. Paid Courses
  selectPaidCourseCategory(cat) {
    this.state.selectedPaidCourseCategory = cat;
    this.renderPaidCourses();
  },

  renderPaidCourses() {
    const navContainer = document.getElementById('courses-folder-nav');
    const crumbContainer = document.getElementById('courses-folder-breadcrumb');
    const container = document.getElementById('paid-courses-list');
    if (!container) return;

    const allCourses = this.state.courses || [];
    const afCourses = allCourses.filter(c => (c.title || '').toLowerCase().includes('airforce') || (c.category || '').toLowerCase().includes('airforce'));
    const navyCourses = allCourses.filter(c => (c.title || '').toLowerCase().includes('navy') || (c.category || '').toLowerCase().includes('navy'));
    const armyCourses = allCourses.filter(c => (c.title || '').toLowerCase().includes('army') || (c.category || '').toLowerCase().includes('army'));

    const activeCat = this.state.selectedPaidCourseCategory || 'all';

    let filtered = allCourses;
    let folderLabel = 'All Defence Batches';
    let folderIcon = '📁';

    if (activeCat === 'airforce') {
      filtered = afCourses;
      folderLabel = 'Airforce Agniveer Vayu Batches Folder';
      folderIcon = '✈️';
    } else if (activeCat === 'navy') {
      filtered = navyCourses;
      folderLabel = 'Indian Navy SSR / MR Batches Folder';
      folderIcon = '⚓';
    } else if (activeCat === 'army') {
      filtered = armyCourses;
      folderLabel = 'Indian Army Agniveer Batches Folder';
      folderIcon = '🎖️';
    }

    if (navContainer) {
      navContainer.innerHTML = `
        <button class="folder-tab-btn ${activeCat === 'all' ? 'active' : ''}" onclick="App.selectPaidCourseCategory('all')">
          All Batches Folder <span class="folder-tab-badge">${allCourses.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'airforce' ? 'active' : ''}" onclick="App.selectPaidCourseCategory('airforce')">
          Airforce Folder <span class="folder-tab-badge">${afCourses.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'navy' ? 'active' : ''}" onclick="App.selectPaidCourseCategory('navy')">
          Navy Folder <span class="folder-tab-badge">${navyCourses.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'army' ? 'active' : ''}" onclick="App.selectPaidCourseCategory('army')">
          Army Folder <span class="folder-tab-badge">${armyCourses.length}</span>
        </button>
      `;
    }

    if (crumbContainer) {
      crumbContainer.innerHTML = `
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 Course_Vault</span>
          <span class="crumb-sep">›</span>
          <span>Online_Batches</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">${folderIcon} ${folderLabel}/</span>
          <span class="crumb-count">${filtered.length} Complete Programs</span>
        </div>
      `;
    }

    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-folder-box" style="grid-column: 1 / -1; padding:3rem 1.5rem; text-align:center;">
          <div style="font-size:2.8rem; margin-bottom:0.5rem;">🎓</div>
          <h4 style="font-size:1.2rem; color:#0a192f; margin-bottom:0.35rem;">No Batches In This Folder Yet</h4>
          <p style="color:#64748b; font-size:0.9rem; max-width:440px; margin:0 auto 1.25rem;">
            New target batches will be published soon by SKC faculty.
          </p>
          ${isAdmin ? `
          <button class="btn btn-primary" onclick="App.openUploadModal('course')">
            + 🎓 Create First Batch / Course
          </button>
          ` : `
          <button class="btn btn-outline" onclick="App.selectPaidCourseCategory('all')">View All Batches</button>
          `}
        </div>
      `;
      return;
    }

    container.innerHTML = filtered.map(course => {
      const isEnrolled = this.hasBatchAccess(course.id);
      const isPending = this.isBatchPendingApproval(course.id);
      return `
        <div class="content-card">
          <img src="${course.thumbnail || course.poster || '/uploads/banner.png'}" class="content-card-thumb course-card-img" alt="${course.title}" loading="lazy" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='/uploads/banner.png'}else{this.onerror=null;this.style.visibility='hidden'}">
          <div class="content-card-body">
            <span class="batch-badge" style="background:#e0f2fe; color:#0369a1;">${[course.category, course.badge].filter(Boolean).join(' • ')}</span>
            <h3>${course.title}</h3>
            <p>${course.description}</p>
            <ul class="card-meta-list">
              ${(course.features || []).map(f => `<li><span style="color:#10b981;">✓</span> ${f}</li>`).join('')}
              <li><span style="color:#0284c7;">🎥</span> ${course.videos ? course.videos.length : 0} Video Lectures Included</li>
              <li><span style="color:#f59e0b;">📝</span> ${course.htmlMocks ? course.htmlMocks.length : 0} HTML & CBT Practice Tests</li>
              <li><span style="color:#10b981;">📑</span> ${course.pdfs ? course.pdfs.length : 0} Class Notes PDFs</li>
            </ul>
            <div class="card-pricing-row">
              <div class="price-box">
                <span class="current-price">₹${course.price}</span>
                <span class="original-price">₹${course.originalPrice}</span>
              </div>
              ${isEnrolled ? `
                <button class="btn btn-defence" onclick="App.openCourseViewer('${course.id}')">
                  ✓ Enter Classroom (Granted)
                </button>
              ` : (isPending ? `
                <button class="btn btn-outline" style="border:1.5px solid #f59e0b; color:#d97706; background:#fffbeb; font-weight:700;" onclick="App.openCourseViewer('${course.id}')">
                  ⏳ Pending Admin Permission
                </button>
              ` : `
                <button class="btn btn-primary" onclick="App.openCheckoutModal('course', '${course.id}', '${course.title}', ${course.price})">
                  🔒 Join Batch (₹${course.price})
                </button>
              `)}
            </div>
            ${isAdmin ? `
            <div style="display:flex; gap:0.5rem; margin-top:0.75rem; border-top:1px dashed #cbd5e1; padding-top:0.75rem;">
              <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem;" onclick="App.openEditCourseModal('${course.id}')">
                ✏️ Edit Batch
              </button>
              <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteCourse('${course.id}')">
                🗑️ Delete Batch
              </button>
            </div>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  },

  openCourseViewer(courseId, activeFolder = 'videos') {
    this.closeModal('generic-modal');
    this.state.activeCourseId = courseId;
    this.state.activeCourseFolder = activeFolder;
    this.navigateTo('course-classroom');
  },

  renderCourseClassroom() {
    const courseId = this.state.activeCourseId || 'course_1';
    const activeFolder = this.state.activeCourseFolder || 'videos';
    const course = (this.state.courses || []).find(c => c.id === courseId) || (this.state.courses || [])[0];
    const container = document.getElementById('course-classroom-container');
    if (!course || !container) return;

    const breadcrumbTag = document.getElementById('course-classroom-breadcrumb-tag');
    if (breadcrumbTag) breadcrumbTag.textContent = `${course.title} • Classroom`;

    // Access Check: Admin permission required
    if (!this.hasBatchAccess(courseId)) {
      const isPending = this.isBatchPendingApproval(courseId);
      const user = this.state.user;
      const userName = user ? user.name : 'Candidate';
      const userPhone = user ? (user.phone || '') : '';

      container.innerHTML = `
        <div style="max-width:720px; margin:2rem auto; background:#ffffff; border:2px solid ${isPending ? '#f59e0b' : '#ef4444'}; border-radius:14px; padding:2rem; box-shadow:0 10px 25px rgba(0,0,0,0.08); text-align:center;">
          <div style="width:72px; height:72px; margin:0 auto 1rem; border-radius:50%; background:${isPending ? '#fef3c7' : '#fee2e2'}; display:flex; align-items:center; justify-content:center; font-size:2.2rem;">
            ${isPending ? '⏳' : '🔒'}
          </div>
          
          <span class="batch-badge" style="background:${isPending ? '#fef3c7' : '#fee2e2'}; color:${isPending ? '#b45309' : '#dc2626'}; font-weight:800; font-size:0.82rem; padding:0.3rem 0.8rem; border-radius:20px;">
            ${isPending ? '⏳ ACCESS STATUS: PENDING ADMIN PERMISSION' : '🔒 COURSE CLASSROOM LOCKED'}
          </span>

          <h3 style="font-size:1.45rem; color:#0a192f; margin:1rem 0 0.5rem; font-weight:800;">
            ${course.title}
          </h3>

          <p style="color:#475569; font-size:0.95rem; line-height:1.6; max-width:580px; margin:0 auto 1.5rem;">
            ${isPending ? `
              आपका इस कोर्स में शामिल होने का अनुरोध प्राप्त हो चुका है। डायरेक्टर <strong>शुभम सर (Shubham Sir)</strong> द्वारा वेरिफिकेशन के बाद ही परमिशन ग्रांट की जाएगी।
            ` : `
              इस बैच का पूरा स्टडी मटेरियल (वीडियो लेक्चर्स, क्लास नोट्स PDFs और टेस्ट) केवल एडमिन की अनुमति प्राप्त स्टूडेंट्स के लिए ही उपलब्ध है।
            `}
          </p>

          ${isPending ? `
            <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:1rem 1.25rem; margin-bottom:1.5rem; text-align:left; font-size:0.88rem; color:#92400e;">
              <div style="font-weight:800; margin-bottom:0.25rem;">📌 आपका अनुरोध विवरण (Under Review):</div>
              <div>• <strong>Student Name:</strong> ${userName}</div>
              ${userPhone ? `<div>• <strong>Mobile Number:</strong> ${userPhone}</div>` : ''}
              <div>• <strong>Batch:</strong> ${course.title} (₹${course.price})</div>
              <div>• <strong>Status:</strong> <span style="background:#fef3c7; color:#b45309; padding:2px 8px; border-radius:4px; font-weight:700;">Admin Approval Pending</span></div>
            </div>

            <div style="display:flex; gap:0.75rem; justify-content:center; flex-wrap:wrap;">
              <a href="https://wa.me/919876543210?text=Hello%20Shubham%20Sir,%20I%20have%20submitted%20my%20request%20for%20${encodeURIComponent(course.title)}.%20Please%20grant%20my%20permission.%20Name:%20${encodeURIComponent(userName)}%20Phone:%20${encodeURIComponent(userPhone)}" target="_blank" class="btn btn-primary" style="background:#25D366; border-color:#25D366; font-weight:800; padding:0.75rem 1.5rem; display:inline-flex; align-items:center; gap:0.5rem; text-decoration:none;">
                💬 Request Permission on WhatsApp
              </a>
              <button class="btn btn-outline" style="font-weight:700; padding:0.75rem 1.25rem;" onclick="App.navigateTo('paid-courses')">
                ← Back to Courses
              </button>
            </div>
          ` : `
            <div style="display:flex; gap:0.75rem; justify-content:center; flex-wrap:wrap;">
              <button class="btn btn-primary" style="background:#0284c7; border:none; font-weight:800; padding:0.75rem 1.5rem;" onclick="App.openCheckoutModal('course', '${course.id}', '${course.title}', ${course.price})">
                💳 Join Batch & Submit Request (₹${course.price})
              </button>
              <button class="btn btn-secondary" style="font-weight:700; padding:0.75rem 1.25rem;" onclick="App.navigateTo('paid-courses')">
                ← Back
              </button>
            </div>
          `}
        </div>
      `;
      return;
    }

    this.state.courseViewActiveFolders[course.id] = activeFolder;

    const videos = course.videos || [];
    const pdfs = course.pdfs || [];
    const mocks = course.htmlMocks || [];

    let folderTitle = 'Video Lectures';
    let folderIcon = '🎥';
    let countText = `${videos.length} Lectures`;

    if (activeFolder === 'pdfs') {
      folderTitle = 'Class Notes & Formula PDFs';
      folderIcon = '📑';
      countText = `${pdfs.length} Documents`;
    } else if (activeFolder === 'tests') {
      folderTitle = 'Interactive HTML Practice Tests';
      folderIcon = '🖥️';
      countText = `${mocks.length} CBT Tests`;
    }

    container.innerHTML = `
      <div>
        <div style="background:linear-gradient(135deg, #0a192f 0%, #1e3a8a 100%); color:#fff; padding:1.25rem 1.4rem; border-radius:12px; margin-bottom:1.25rem; border:1.5px solid #0284c7;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
            <div>
              <span style="background:#0284c7; color:#fff; font-weight:800; font-size:0.75rem; padding:0.2rem 0.55rem; border-radius:4px; text-transform:uppercase;">
                🎓 ${course.category || 'DEFENCE BATCH'}
              </span>
              <h3 style="font-size:1.3rem; margin:0.35rem 0; color:#fff; font-weight:800;">${course.title}</h3>
              <p style="color:#cbd5e1; font-size:0.85rem; margin:0; max-width:650px;">${course.description}</p>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <span style="background:rgba(255,255,255,0.15); color:#fff; font-size:0.75rem; font-weight:700; padding:0.25rem 0.6rem; border-radius:6px;">
                🎥 ${videos.length} Lectures
              </span>
              <span style="background:rgba(255,255,255,0.15); color:#fff; font-size:0.75rem; font-weight:700; padding:0.25rem 0.6rem; border-radius:6px;">
                📑 ${pdfs.length} PDFs
              </span>
              <span style="background:rgba(255,255,255,0.15); color:#fff; font-size:0.75rem; font-weight:700; padding:0.25rem 0.6rem; border-radius:6px;">
                🖥️ ${mocks.length} Tests
              </span>
            </div>
          </div>
        </div>

        <!-- Course Folder Tabs -->
        <div class="folder-nav-tabs">
          <button class="folder-tab-btn ${activeFolder === 'videos' ? 'active' : ''}" onclick="App.openCourseViewer('${course.id}', 'videos')">
            🎥 Video Lectures Folder <span class="folder-tab-badge">${videos.length}</span>
          </button>
          <button class="folder-tab-btn ${activeFolder === 'pdfs' ? 'active' : ''}" onclick="App.openCourseViewer('${course.id}', 'pdfs')">
            📑 Class Notes PDFs Folder <span class="folder-tab-badge">${pdfs.length}</span>
          </button>
          <button class="folder-tab-btn ${activeFolder === 'tests' ? 'active' : ''}" onclick="App.openCourseViewer('${course.id}', 'tests')">
            🖥️ HTML Practice Tests Folder <span class="folder-tab-badge">${mocks.length}</span>
          </button>
        </div>

        <!-- Breadcrumb -->
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 Course_Root</span>
          <span class="crumb-sep">›</span>
          <span>${course.category || 'Batch'}</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">${folderIcon} ${folderTitle}/</span>
          <span class="crumb-count">${countText}</span>
        </div>

        ${isAdmin ? `
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:0.85rem 1.1rem; margin-bottom:1.25rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
            <span style="font-weight:800; color:#0f172a; font-size:0.9rem;">🛠️ Batch Upload Controls:</span>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <button class="btn btn-primary" style="background:#ef4444; border-color:#ef4444; font-size:0.82rem; padding:0.4rem 0.8rem; font-weight:700;" onclick="App.openUploadCourseVideoModal('${course.id}')">
                + 🎥 Add Video
              </button>
              <button class="btn btn-primary" style="background:#0284c7; border-color:#0284c7; font-size:0.82rem; padding:0.4rem 0.8rem; font-weight:700;" onclick="App.openUploadCoursePdfModal('${course.id}')">
                + 📑 Upload Class PDF
              </button>
              <button class="btn btn-primary" style="background:#10b981; border-color:#10b981; font-size:0.82rem; padding:0.4rem 0.8rem; font-weight:700;" onclick="App.openUploadCourseMockModal('${course.id}')">
                + 🖥️ Upload HTML Mock / Quiz
              </button>
            </div>
          </div>
        ` : ''}

        <!-- FOLDER CONTENT: VIDEOS -->
        ${activeFolder === 'videos' ? `
          <div style="display:flex; flex-direction:column; gap:0.75rem;">
            ${videos.length === 0 ? `
              <div class="empty-folder-box">
                <div style="font-size:2.5rem; margin-bottom:0.5rem;">🎥</div>
                <h4 style="font-size:1.1rem; color:#0a192f; margin-bottom:0.35rem;">No Video Lectures in this Folder</h4>
                <p style="color:#64748b; font-size:0.85rem;">New video lectures will appear here once published by faculty.</p>
                ${isAdmin ? `
                  <button class="btn btn-primary" style="margin-top:0.75rem; background:#ef4444; border:none;" onclick="App.openUploadCourseVideoModal('${course.id}')">
                    + 🎥 Add First Video Lecture
                  </button>
                ` : ''}
              </div>
            ` : videos.map(v => {
              const ytId = v.youtubeId || App.extractYoutubeId(v.youtubeUrl || v.url || '');
              const thumbUrl = v.thumbnail || v.hqThumbnail || (ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : '/uploads/banner.png');
              return `
              <div class="folder-item-card">
                <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.5rem; flex-wrap:wrap;">
                  <span style="background:#ef4444; color:#fff; font-size:0.72rem; font-weight:800; padding:0.15rem 0.45rem; border-radius:4px;">▶ Video Lecture</span>
                  <span style="font-size:0.75rem; color:#64748b; margin-left:auto;">⏱️ ${v.duration || '45 Mins'} • Full HD</span>
                </div>
                <div class="gd-card-media-layout">
                  <div class="gd-card-thumb-container" onclick="App.playVideoModal('${ytId || 'ysz5S6PUM-U'}', '${(v.title || 'Video Lecture').replace(/'/g, "\\'")}')">
                    <img src="${thumbUrl}" alt="${(v.title || 'Video Lecture').replace(/"/g, '')}" class="yt-thumb-img" loading="lazy" decoding="async" onerror="if(this.dataset.fb!=='hq'&&'${ytId}'){this.dataset.fb='hq';this.src='https://img.youtube.com/vi/${ytId}/hqdefault.jpg'}else if(this.dataset.fb!=='logo'){this.dataset.fb='logo';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
                    <div class="gd-card-thumb-overlay">
                      <div class="gd-card-play-icon">▶</div>
                    </div>
                  </div>
                  <div style="width:100%;">
                    <h4 style="font-size:1.02rem; color:#0a192f; margin-bottom:0.35rem; font-weight:700; line-height:1.35;">${v.title}</h4>
                    <p style="font-size:0.83rem; color:#475569; margin-bottom:0.65rem; line-height:1.4;">${v.description || v.notes || 'Full syllabus defence video lecture with key concept breakdown and exam strategy.'}</p>
                  </div>
                </div>
                <div class="gd-card-actions-row">
                  <button class="btn btn-secondary" style="background:#fee2e2; color:#dc2626; border:1px solid #fca5a5; font-size:0.82rem; padding:0.45rem 0.85rem;" onclick="App.playVideoModal('${ytId || 'ysz5S6PUM-U'}', '${(v.title || 'Video Lecture').replace(/'/g, "\\'")}')">
                    ▶ Watch Video Lecture
                  </button>
                  ${isAdmin ? `
                    <button class="btn btn-outline" style="color:#dc2626; border-color:#fca5a5; font-size:0.8rem; padding:0.35rem 0.75rem; margin-left:auto;" onclick="App.deleteCourseVideo('${course.id}', '${v.id}')">
                      🗑️ Delete Video
                    </button>
                  ` : ''}
                </div>
              </div>
            `;}).join('')}
          </div>
        ` : ''}

        <!-- FOLDER CONTENT: PDFS -->
        ${activeFolder === 'pdfs' ? `
          <div style="display:flex; flex-direction:column; gap:0.75rem;">
            ${pdfs.length === 0 ? `
              <div class="empty-folder-box">
                <div style="font-size:2.5rem; margin-bottom:0.5rem;">📑</div>
                <h4 style="font-size:1.1rem; color:#0a192f; margin-bottom:0.35rem;">No PDFs in this Folder</h4>
                <p style="color:#64748b; font-size:0.85rem;">Class notes and formula sheets will be uploaded soon.</p>
                ${isAdmin ? `
                  <button class="btn btn-primary" style="margin-top:0.75rem; background:#0284c7; border:none;" onclick="App.openUploadCoursePdfModal('${course.id}')">
                    + 📑 Upload First PDF Notes
                  </button>
                ` : ''}
              </div>
            ` : pdfs.map(p => `
              <div class="folder-item-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
                <div>
                  <strong style="color:#0f172a; font-size:0.95rem; display:block;">📄 ${p.title}</strong>
                  <span style="font-size:0.8rem; color:#64748b;">Pages: ${p.pages || 30} • Size: ${p.size || '3.2 MB'} • Watermark Protected</span>
                </div>
                <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap;">
                  <button class="btn btn-outline" style="padding:0.35rem 0.75rem; font-size:0.8rem;" onclick="App.previewPdf('${p.url}')">
                    Preview
                  </button>
                  <button class="btn btn-defence" style="padding:0.35rem 0.75rem; font-size:0.8rem;" onclick="App.downloadWatermarkedPdf('${p.url}')">
                    ⬇ Download PDF
                  </button>
                  ${isAdmin ? `
                    <button class="btn btn-outline" style="color:#dc2626; border-color:#fca5a5; font-size:0.8rem; padding:0.35rem 0.65rem;" onclick="App.deleteCoursePdf('${course.id}', '${p.id}')">
                      🗑️ Delete
                    </button>
                  ` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <!-- FOLDER CONTENT: HTML MOCKS -->
        ${activeFolder === 'tests' ? `
          <div style="display:flex; flex-direction:column; gap:0.75rem;">
            ${mocks.length === 0 ? `
              <div class="empty-folder-box">
                <div style="font-size:2.5rem; margin-bottom:0.5rem;">🖥️</div>
                <h4 style="font-size:1.1rem; color:#0a192f; margin-bottom:0.35rem;">No CBT Tests in this Folder</h4>
                <p style="color:#64748b; font-size:0.85rem;">Practice tests will be assigned during course progression.</p>
                ${isAdmin ? `
                  <button class="btn btn-primary" style="margin-top:0.75rem; background:#10b981; border:none;" onclick="App.openUploadCourseMockModal('${course.id}')">
                    + 🖥️ Upload First HTML Mock / Quiz
                  </button>
                ` : ''}
              </div>
            ` : mocks.map(hm => `
              <div class="folder-item-card" style="background:#fffdf5; border-color:#fef08a; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
                <div>
                  <strong style="color:#713f12; font-size:0.95rem; display:block;">📝 ${hm.title}</strong>
                  <span style="font-size:0.8rem; color:#854d0e;">Marks: ${hm.totalMarks || 50} • Time Limit: ${hm.durationMinutes || 45} Mins • Instant Result</span>
                </div>
                <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap;">
                  <button class="btn btn-primary" style="padding:0.4rem 0.9rem; font-size:0.82rem; background:#10b981; border-color:#10b981;" onclick="${hm.htmlUrl ? `App.launchHtmlQuiz('${hm.htmlUrl}', '${(hm.title || 'CBT Mock').replace(/'/g, "\\'")}', '${hm.id || ''}', ${hm.totalMarks || 0}, ${hm.cutoffMarks || 0}, '${hm.pdfUrl || ''}')` : `App.startHtmlMock('${(hm.title || '').replace(/'/g, "\\'")}')`}">
                    ▶ Start CBT Test
                  </button>
                  ${hm.pdfUrl ? `
                    <button class="btn btn-outline" style="padding:0.4rem 0.75rem; font-size:0.8rem;" onclick="App.downloadWatermarkedPdf('${hm.pdfUrl}')">
                      📄 PDF Paper
                    </button>
                  ` : ''}
                  ${isAdmin ? `
                    <button class="btn btn-outline" style="color:#dc2626; border-color:#fca5a5; font-size:0.8rem; padding:0.35rem 0.65rem;" onclick="App.deleteCourseMock('${course.id}', '${hm.id}')">
                      🗑️ Delete
                    </button>
                  ` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  },

  // 2. Free Test Series
  selectFreeTestCategory(cat) {
    this.state.selectedFreeTestCategory = cat;
    this.renderFreeTests();
  },

  renderFreeTests() {
    const navContainer = document.getElementById('free-tests-folder-nav');
    const crumbContainer = document.getElementById('free-tests-folder-breadcrumb');
    const container = document.getElementById('free-tests-list');
    if (!container) return;

    const allTests = this.state.freeTests || [];
    const afTests = allTests.filter(t => (t.exam || '').toLowerCase().includes('airforce'));
    const navyTests = allTests.filter(t => (t.exam || '').toLowerCase().includes('navy'));
    const armyTests = allTests.filter(t => (t.exam || '').toLowerCase().includes('army'));

    const activeCat = this.state.selectedFreeTestCategory || 'all';

    let filtered = allTests;
    let folderLabel = 'All Free CBT Tests';
    let folderIcon = '📁';

    if (activeCat === 'airforce') {
      filtered = afTests;
      folderLabel = 'Airforce Agniveer Vayu Free Mocks Folder';
      folderIcon = '✈️';
    } else if (activeCat === 'navy') {
      filtered = navyTests;
      folderLabel = 'Indian Navy SSR / MR Free Mocks Folder';
      folderIcon = '⚓';
    } else if (activeCat === 'army') {
      filtered = armyTests;
      folderLabel = 'Indian Army Agniveer Free Mocks Folder';
      folderIcon = '🎖️';
    }

    // Calculate Indian Standard Time (IST) 10:00 AM - 05:00 PM Window
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    const ist = new Date(utc + (3600000 * 5.5));
    const currentMins = ist.getHours() * 60 + ist.getMinutes();
    const isLive = currentMins >= 600 && currentMins < 1020;
    const isUpcoming = currentMins < 600;
    const isClosed = currentMins >= 1020;
    const istTimeStr = ist.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

    if (navContainer) {
      navContainer.innerHTML = `
        <button class="folder-tab-btn ${activeCat === 'all' ? 'active' : ''}" onclick="App.selectFreeTestCategory('all')">
          All Free Tests Folder <span class="folder-tab-badge">${allTests.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'airforce' ? 'active' : ''}" onclick="App.selectFreeTestCategory('airforce')">
          Airforce Folder <span class="folder-tab-badge">${afTests.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'navy' ? 'active' : ''}" onclick="App.selectFreeTestCategory('navy')">
          Navy Folder <span class="folder-tab-badge">${navyTests.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'army' ? 'active' : ''}" onclick="App.selectFreeTestCategory('army')">
          Army Folder <span class="folder-tab-badge">${armyTests.length}</span>
        </button>
      `;
    }

    if (crumbContainer) {
      crumbContainer.innerHTML = `
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 CBT_Platform</span>
          <span class="crumb-sep">›</span>
          <span>Free_Mock_Series</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">${folderIcon} ${folderLabel}/</span>
          <span class="crumb-count">${filtered.length} Online Tests Ready</span>
        </div>
      `;
    }

    // Top Daily 10 AM - 5 PM Live Window Banner
    let bannerHtml = `
      <div style="grid-column: 1 / -1; background:linear-gradient(135deg, ${isLive ? '#064e3b 0%, #065f46 60%, #047857 100%' : (isUpcoming ? '#0f172a 0%, #1e293b 100%' : '#450a0a 0%, #7f1d1d 100%')}); border:1.5px solid ${isLive ? '#34d399' : (isUpcoming ? '#38bdf8' : '#f87171')}; border-radius:14px; padding:1.25rem 1.4rem; color:#fff; box-shadow:0 8px 24px rgba(0,0,0,0.12); margin-bottom:0.75rem;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:1rem;">
          <div>
            <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.35rem; flex-wrap:wrap;">
              <span class="batch-badge" style="background:${isLive ? '#10b981' : (isUpcoming ? '#0284c7' : '#ef4444')}; color:#fff; font-weight:800; font-size:0.75rem;">
                ${isLive ? '🟢 LIVE TEST WINDOW OPEN' : (isUpcoming ? '⏳ UPCOMING TODAY (STARTS AT 10:00 AM)' : '🔒 TODAY\'S LIVE WINDOW CLOSED (CLOSED AT 5:00 PM)')}
              </span>
              <span style="font-size:0.8rem; color:#e2e8f0; font-weight:600;">
                ⏰ Daily Window: 10:00 AM to 05:00 PM IST (Current Time: ${istTimeStr})
              </span>
            </div>
            <h3 style="font-size:1.35rem; font-weight:900; margin:0 0 0.25rem 0; color:#fff;">
              ${isLive ? '🔥 Daily All-India Free Mock Test is LIVE!' : (isUpcoming ? '⏰ Daily Mock Test starts today at 10:00 AM IST' : '🏆 Today\'s Test Window Closed — Results & Rankings Ready')}
            </h3>
            <p style="margin:0; font-size:0.85rem; color:#cbd5e1; max-width:680px; line-height:1.4;">
              ${isLive ? 'Attempt between 10:00 AM and 05:00 PM to secure your All-India Rank! Scores and rankings are shared on Telegram.' : (isUpcoming ? 'Prepare your notes! The competitive window will open at 10:00 AM sharp and close at 5:00 PM.' : 'The competitive test window closed at 5:00 PM. Check your official ranking below or attempt in practice mode.')}
            </p>
          </div>
          <div style="display:flex; gap:0.6rem; flex-wrap:wrap;">
            <button class="btn btn-primary" style="background:#f59e0b; border-color:#f59e0b; color:#0a192f; font-weight:800; font-size:0.85rem; padding:0.55rem 1.15rem;" onclick="App.openLeaderboardModal('free_srt_daily_01')">
              🏆 View Today\'s Leaderboard
            </button>
          </div>
        </div>
      </div>
    `;

    if (filtered.length === 0) {
      container.innerHTML = bannerHtml + `
        <div class="empty-folder-box" style="grid-column: 1 / -1;">
          <div style="font-size:2.5rem; margin-bottom:0.5rem;">📝</div>
          <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:0.35rem;">No Free Tests In This Folder Yet</h4>
          <p style="color:#64748b; font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
            New mock tests are uploaded weekly by SKC faculty.
          </p>
          <button class="btn btn-outline" onclick="App.selectFreeTestCategory('all')">View All Tests</button>
        </div>
      `;
      return;
    }

    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');
    container.innerHTML = bannerHtml + filtered.map(test => `
      <div class="content-card" style="border:1.5px solid #bfdbfe; border-radius:14px; box-shadow:0 4px 14px rgba(0,0,0,0.06); display:flex; flex-direction:column; background:#fff; overflow:hidden;">
        <div class="content-card-body" style="padding:1.25rem; display:flex; flex-direction:column; height:100%;">
          
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.5rem; flex-wrap:wrap;">
            <span class="batch-badge" style="background:${test.isDailyLive ? (isLive ? '#dcfce7' : '#f1f5f9') : '#dbeafe'}; color:${test.isDailyLive ? (isLive ? '#15803d' : '#475569') : '#1d4ed8'}; font-weight:800; font-size:0.75rem;">
              ${test.isDailyLive ? (isLive ? '🟢 LIVE NOW (10 AM - 5 PM)' : (isClosed ? '🔒 WINDOW CLOSED' : '⏳ STARTS 10:00 AM')) : (test.htmlUrl ? '🖥️ INTERACTIVE CBT MOCK' : '🟢 FREE MOCK TEST')}
            </span>
            <span style="font-size:0.75rem; color:#64748b; font-weight:600;">
              Free Access • ${test.exam || 'Agniveer'}
            </span>
          </div>

          <h3 style="font-size:1.15rem; color:#0a192f; margin:0.35rem 0 0.5rem 0; font-weight:800; line-height:1.35;">
            ${test.title}
          </h3>

          <p style="margin:0 0 0.75rem 0; font-size:0.83rem; color:#475569; line-height:1.4;">
            ${test.instructions || 'Standard Airforce & Defence exam rules apply. Complete within time limit.'}
          </p>

          <div style="display:flex; gap:0.6rem; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.4rem 0.65rem; margin-bottom:0.85rem; font-size:0.78rem; color:#334155; flex-wrap:wrap;">
            <span>📊 <strong>${(test.questions && test.questions.length > 0) ? (test.questions.length + ' Qs') : (test.htmlUrl ? 'HTML CBT Test' : 'PDF Paper')}</strong></span>
            <span>⏱️ <strong>${test.durationMinutes || 15} Mins</strong></span>
            <span>🎯 <strong>+${test.positiveMarks || 1} / -${test.negativeMarks || 0.25}</strong></span>
            <span>🏆 <strong>All-India Ranking</strong></span>
          </div>

          <div style="margin-top:auto; display:flex; flex-direction:column; gap:0.5rem;">
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <button class="btn btn-primary" style="flex:1; min-width:140px; font-weight:800; font-size:0.85rem; padding:0.55rem; background:#0284c7; border-color:#0284c7;" onclick="App.startDailyLiveTest('${test.id}')">
                ${test.isDailyLive ? (isLive ? '🚀 Attempt Live Test' : (isClosed ? '📝 Practice in Review Mode' : '▶ Start Test')) : (test.htmlUrl ? '🖥️ Launch Interactive Mock' : '🚀 Start Free Test')}
              </button>
              <button class="btn btn-defence" style="flex:1; min-width:130px; font-weight:700; font-size:0.82rem; padding:0.55rem;" onclick="App.openLeaderboardModal('${test.id}')">
                🏆 View Leaderboard
              </button>
            </div>

            ${test.pdfUrl ? `
              <button class="btn btn-outline" style="width:100%; font-size:0.8rem; padding:0.35rem;" onclick="App.downloadWatermarkedPdf('${test.pdfUrl}')">
                ⬇ Download Solved Question Paper PDF
              </button>
            ` : ''}

            ${isAdmin ? `
              <div style="display:flex; gap:0.5rem; margin-top:0.4rem; border-top:1px dashed #e2e8f0; padding-top:0.5rem;">
                <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem;" onclick="App.openEditModal('free-test', '${test.id}')">
                  ✏️ Edit
                </button>
                <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('free-test', '${test.id}')">
                  🗑️ Delete
                </button>
              </div>
            ` : ''}
          </div>

        </div>
      </div>
    `).join('');
  },

  startDailyLiveTest(testId) {
    const test = (this.state.freeTests || []).find(t => t.id === testId) ||
                 this.state.paidTestSeries.flatMap(s => s.tests || []).find(t => t.id === testId);
    if (!test) return alert('Test not found');

    let studentName = (this.state.user && this.state.user.name) || localStorage.getItem('skc_student_name');
    let studentPhone = (this.state.user && this.state.user.phone) || localStorage.getItem('skc_student_phone');

    if (!studentName || studentName === 'Aspirant' || !studentPhone) {
      const enteredName = prompt('Enter your Full Name for All-India Leaderboard Ranking:\n(अपना नाम दर्ज करें ताकि आपका रिजल्ट ऑल-इंडिया रैंकिंग में दिखे):', studentName || '');
      if (!enteredName || !enteredName.trim()) {
        alert('Name is required to participate in the ranking / नाम दर्ज करना अनिवार्य है।');
        return;
      }
      const enteredPhone = prompt('Enter your 10-digit Mobile Number:\n(अपना 10 अंकों का मोबाइल नंबर दर्ज करें):', studentPhone || '');
      if (!enteredPhone || enteredPhone.replace(/\D/g, '').length < 10) {
        alert('Valid 10-digit mobile number is required / 10 अंकों का मोबाइल नंबर अनिवार्य है।');
        return;
      }

      studentName = enteredName.trim();
      studentPhone = enteredPhone.replace(/\D/g, '');
      localStorage.setItem('skc_student_name', studentName);
      localStorage.setItem('skc_student_phone', studentPhone);
    }

    this.launchTest(testId);
  },

  launchTest(testId) {
    const test = (this.state.freeTests || []).find(t => t.id === testId) ||
                 (this.state.paidTestSeries || []).flatMap(s => s.tests || []).find(t => t.id === testId);
    if (!test) return alert('Test paper not found');

    const hasQuestions = Array.isArray(test.questions) && test.questions.length > 0;

    // 1. Prefer interactive uploaded HTML Quiz if no structured CBT JSON questions exist (or HTML mock mode)
    if (test.htmlUrl && !hasQuestions) {
      this.launchHtmlQuiz(test.htmlUrl, test.title, test.id, test.totalMarks || 0, test.cutoffMarks || 0, test.pdfUrl || '');
      return;
    }

    // 2. If structured CBT questions exist, start the CBT Online Test Engine
    if (hasQuestions) {
      this.navigateTo('test-viewport');
      this._cbtTestPdf = test.pdfUrl || ''; this._cbtTestTitle = test.title || '';
      window.cbtEngineInstance = new CBTTestEngine(test, (result) => {
        App.showScorecard(result);
      });
      window.cbtEngineInstance.start();
      return;
    }

    // 3. Fallback if test only has an HTML URL or PDF Paper attached
    if (test.htmlUrl) {
      this.launchHtmlQuiz(test.htmlUrl, test.title, test.id, test.totalMarks || 0, test.cutoffMarks || 0, test.pdfUrl || '');
      return;
    }
    if (test.pdfUrl) {
      this.previewPdf(test.pdfUrl);
      return;
    }

    alert('⚠️ इस टेस्ट में अभी कोई प्रश्न (Questions) या HTML क्विज़ फाइल अपलोड नहीं की गई है।\n\nAdmin Panel में जाकर Edit बटन से HTML Quiz या Questions जोड़ें।');
  },

  showScorecard(result) {
    const container = document.getElementById('cbt-viewport') || document.getElementById('view-test-viewport');
    if (!container) return;

    container.innerHTML = `
      <div class="analytics-card">
        <div class="score-hero-banner">
          <span style="text-transform:uppercase; font-size:0.8rem; font-weight:700; letter-spacing:1px; color:#f59e0b;">
            Official CBT Performance Report
          </span>
          <h2 style="font-size:1.8rem; margin:0.35rem 0 1.25rem; color:#fff;">${result.title}</h2>
          
          <div class="score-big-circle">
            <strong>${result.finalScore}</strong>
            <span>out of ${result.maxMarks}</span>
          </div>
          <p style="color:#e2e8f0; font-size:0.95rem;">
            Live All-India Rank: <strong id="cbt-live-air-rank" style="color:#f59e0b;">#${result.rank}</strong> <span id="cbt-live-total-participants" style="font-size:0.85rem; color:#94a3b8;"></span> • Percentile: <strong style="color:#38bdf8;">${result.percentile}%</strong>
          </p>
        </div>

        <div class="analytics-kpi-grid">
          <div class="kpi-tile">
            <strong>${result.totalQuestions}</strong>
            <span>Total Qs</span>
          </div>
          <div class="kpi-tile" style="border-bottom:3px solid #10b981;">
            <strong style="color:#10b981;">${result.correctCount}</strong>
            <span>Correct</span>
          </div>
          <div class="kpi-tile" style="border-bottom:3px solid #ef4444;">
            <strong style="color:#ef4444;">${result.incorrectCount}</strong>
            <span>Incorrect</span>
          </div>
          <div class="kpi-tile" style="border-bottom:3px solid #94a3b8;">
            <strong style="color:#64748b;">${result.skipped}</strong>
            <span>Unattempted</span>
          </div>
          <div class="kpi-tile">
            <strong style="color:#0284c7;">${result.accuracy}%</strong>
            <span>Accuracy</span>
          </div>
          <div class="kpi-tile">
            <strong style="color:#d97706;">${result.timeSpentFormatted}</strong>
            <span>Time Spent</span>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.5rem; flex-wrap:wrap; gap:1rem;">
          <h3 style="font-size:1.3rem; color:#0a192f; font-weight:800;">Detailed Answer Key & Explanations</h3>
          ${this._cbtTestPdf ? `<button class="btn btn-primary" style="background:#f59e0b;border:none;color:#1e293b;font-weight:800;padding:0.55rem 1rem;" onclick="App.downloadWatermarkedPdf('${this._cbtTestPdf}')">⬇ Download PDF</button>` : ''}
          <button class="btn btn-defence" onclick="App.downloadWatermarkedPdf('/uploads/pdfs/airforce_intake_02_2025_group_x.pdf')">
            ⬇ Download Solved Paper with Watermark
          </button>
        </div>

        <div class="answer-key-box">
          ${result.questions.map((q, idx) => {
            const userChoice = result.userAnswers[q.id];
            const isCorrect = userChoice === q.answer;
            const isSkipped = userChoice === undefined;
            const statusClass = isSkipped ? 'skipped' : (isCorrect ? 'correct' : 'incorrect');

            return `
              <div class="solution-accordion-item ${statusClass}">
                <div style="display:flex; justify-content:space-between; margin-bottom:0.5rem; font-size:0.85rem; font-weight:700;">
                  <span style="color:#0284c7;">Question ${idx + 1} (${q.section || 'General'})</span>
                  <span>
                    ${isSkipped ? '<span style="color:#64748b;">Skipped (0.00)</span>' : (isCorrect ? '<span style="color:#15803d;">+1.00 Correct</span>' : '<span style="color:#dc2626;">-0.25 Incorrect</span>')}
                  </span>
                </div>
                <p style="font-weight:600; color:#0f172a; margin-bottom:0.75rem;">${q.question}</p>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.5rem; font-size:0.9rem; margin-bottom:0.75rem;">
                  ${q.options.map((opt, i) => {
                    const isRight = i === q.answer;
                    const isUserPick = i === userChoice;
                    let style = 'padding:0.4rem 0.6rem; border-radius:6px; border:1px solid #e2e8f0;';
                    if (isRight) style += 'background:#dcfce7; border-color:#86efac; font-weight:700; color:#15803d;';
                    else if (isUserPick) style += 'background:#fee2e2; border-color:#fca5a5; color:#b91c1c;';
                    return `<div style="${style}">(${String.fromCharCode(65 + i)}) ${opt} ${isRight ? '✓ (Correct)' : (isUserPick ? '✗ (Your Choice)' : '')}</div>`;
                  }).join('')}
                </div>
                <div style="background:#f8fafc; border-radius:6px; padding:0.6rem 0.85rem; font-size:0.85rem; color:#334155;">
                  <strong>Explanation:</strong> ${q.explanation || 'Refer to standard defence concepts.'}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div style="display:flex; justify-content:center; gap:0.75rem; margin-top:2rem; flex-wrap:wrap;">
          <button class="btn btn-primary" style="background:#0284c7; border-color:#0284c7; font-weight:800;" onclick="App.openLeaderboardModal('${result.testId}')">
            🏆 View Today's All-India Leaderboard
          </button>
          <button class="btn btn-primary" style="background:#16a34a; border-color:#16a34a; font-weight:800;" onclick="App.copyTelegramResult('${result.testId}')">
            📋 Share My Score on Telegram
          </button>
          <button class="btn btn-outline" onclick="App.navigateTo('free-test-series')">
            ← Return to Free Tests
          </button>
          <button class="btn btn-outline" onclick="App.navigateTo('home')">
            🏠 Home Dashboard
          </button>
        </div>
      </div>
    `;
  },

  // 4. Paid Test Series
  // "add only Airforce,Navy,ICG& Army(don't create by default mocks in this)"
  renderPaidTestSeries() {
    const tabsContainer = document.getElementById('pts-tabs-container');
    const contentContainer = document.getElementById('pts-content-area');
    if (!tabsContainer || !contentContainer) return;

    const categories = ['Airforce', 'Navy', 'ICG', 'Army'];

    tabsContainer.innerHTML = categories.map(cat => {
      const s = this.state.paidTestSeries.find(item => item.name.toLowerCase() === cat.toLowerCase());
      const count = s && s.tests ? s.tests.length : 0;
      return `
        <button class="pts-tab-btn ${this.state.selectedPtsCategory === cat ? 'active' : ''}" onclick="App.selectPtsCategory('${cat}')">
          ${cat === 'Airforce' ? 'Indian Airforce' : (cat === 'Navy' ? 'Indian Navy' : (cat === 'ICG' ? '🛡️ Coast Guard' : 'Indian Army'))}
          <span class="folder-tab-badge" style="margin-left:0.35rem;">${count}</span>
        </button>
      `;
    }).join('');

    const currentSeries = this.state.paidTestSeries.find(s => s.name.toLowerCase() === this.state.selectedPtsCategory.toLowerCase()) || {
      name: this.state.selectedPtsCategory,
      title: `${this.state.selectedPtsCategory} Paid Test Series`,
      price: 349,
      originalPrice: 799,
      description: `Official test series for ${this.state.selectedPtsCategory} examination.`,
      tests: []
    };

    const isPurchased = this.state.user && (this.state.user.purchasedTests || []).includes(currentSeries.id || `pts_${this.state.selectedPtsCategory.toLowerCase()}`);
    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');

    contentContainer.innerHTML = `
      <div class="folder-breadcrumb">
        <span class="crumb-root">📁 CBT_Vault</span>
        <span class="crumb-sep">›</span>
        <span>Paid_Test_Series</span>
        <span class="crumb-sep">›</span>
        <span class="crumb-current">${this.state.selectedPtsCategory} Paid Series Folder/</span>
        <span class="crumb-count">${currentSeries.tests ? currentSeries.tests.length : 0} Mocks Ready</span>
      </div>

      <div class="content-card" style="margin-bottom:1.5rem;">
        <div class="content-card-body">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:1rem;">
            <div>
              <span class="batch-badge" style="background:#fee2e2; color:#b91c1c;">Target Selection Series</span>
              <h3 style="font-size:1.35rem; margin:0.35rem 0;">${currentSeries.title}</h3>
              <p style="color:#64748b;">${currentSeries.description || 'Simulates official online test interface with sectional cut-offs and detailed analysis.'}</p>
            </div>
            <div style="text-align:right;">
              <div class="price-box" style="justify-content:flex-end;">
                <span class="current-price">₹${currentSeries.price}</span>
                <span class="original-price">₹${currentSeries.originalPrice}</span>
              </div>
              <div style="display:flex; gap:0.4rem; justify-content:flex-end; flex-wrap:wrap; margin-top:0.5rem;">
                ${isAdmin ? `
                <button class="btn btn-outline" style="font-size:0.78rem; padding:0.3rem 0.6rem;" onclick="App.openEditSeriesModal('${this.state.selectedPtsCategory}')">
                  ✏️ Edit Series Info
                </button>
                ` : ''}
                ${isPurchased ? `
                  <span style="background:#dcfce7; color:#15803d; font-weight:700; font-size:0.85rem; padding:0.35rem 0.85rem; border-radius:20px; display:inline-block;">
                    ✓ Series Unlocked
                  </span>
                ` : `
                  <button class="btn btn-primary" onclick="App.openCheckoutModal('test', '${currentSeries.id || 'pts_' + this.state.selectedPtsCategory.toLowerCase()}', '${currentSeries.title}', ${currentSeries.price})">
                    Unlock Test Series
                  </button>
                `}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:1rem;">
        <h4 style="font-size:1.15rem; color:#0a192f; font-weight:700;">
          Available Full Length Mocks (${currentSeries.tests ? currentSeries.tests.length : 0})
        </h4>
        ${isAdmin ? `
        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
          <button class="btn btn-secondary" style="background:#0a192f; color:#fff; font-size:0.85rem;" onclick="App.openUploadModal('paid-test', '${this.state.selectedPtsCategory}')">
            + 📤 Upload Mock Test (${this.state.selectedPtsCategory})
          </button>
          <button class="btn btn-primary" style="font-size:0.85rem;" onclick="App.openAddTestModal('${this.state.selectedPtsCategory}')">
            + 🛠️ Create CBT Questions
          </button>
        </div>
        ` : ''}
      </div>

      ${(!currentSeries.tests || currentSeries.tests.length === 0) ? `
        <div style="background:#fff; border:2px dashed #cbd5e1; border-radius:12px; padding:3rem 1.5rem; text-align:center; color:#64748b;">
          <div style="font-size:2.5rem; margin-bottom:0.5rem;">🎯</div>
          <h4 style="color:#0f172a; margin-bottom:0.3rem;">No default mock tests in this section</h4>
          <p style="font-size:0.88rem; max-width:480px; margin:0 auto 1.25rem;">
            Full-length CBT mock tests for ${this.state.selectedPtsCategory} will be published soon by SKC faculty.
          </p>
          ${isAdmin ? `
          <button class="btn btn-primary" onclick="App.openUploadModal('paid-test', '${this.state.selectedPtsCategory}')">
            + 📤 Upload First ${this.state.selectedPtsCategory} Mock Test
          </button>
          ` : ''}
        </div>
      ` : `
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1rem;">
          ${currentSeries.tests.map(t => `
            <div class="content-card">
              <div class="content-card-body">
                <h4>${t.title}</h4>
                <p>${(t.questions && t.questions.length > 0) ? ('Total Questions: ' + t.questions.length) : (t.htmlUrl ? 'Interactive HTML CBT Mock' : 'PDF Question Paper')} • ${t.durationMinutes || 45} Mins${t.totalMarks ? ' • ' + t.totalMarks + ' Marks' : ''}</p>
                <p style="font-size:0.8rem;color:#b45309;font-weight:700;">🎯 Cutoff: ${t.cutoffMarks || Math.round((t.totalMarks||0)*0.6)} Marks • 🏆 All India + State Rank</p>
                <div style="margin-top:auto;">
                  ${isPurchased ? `
                    <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                      <button class="btn btn-primary" style="flex:1;" onclick="${t.htmlUrl ? `App.launchHtmlQuiz('${t.htmlUrl}', '${(t.title || 'Mock Test').replace(/'/g, "\\'")}', '${t.id}', ${t.totalMarks || 0}, ${t.cutoffMarks || 0}, '${t.pdfUrl || ''}')` : `App.launchTest('${t.id}')`}">
                        ▶ Attempt Mock
                      </button>
                      <button class="btn btn-outline" style="padding:0.45rem 0.7rem; font-size:0.82rem;" title="Leaderboard / Rank dekho" onclick="App.openLeaderboardModal('${t.id}')">🏆 Rank</button>
                      ${t.pdfUrl ? `
                        <button class="btn btn-outline" style="padding:0.45rem 0.75rem; font-size:0.82rem;" title="Download PDF Question Paper" onclick="App.downloadWatermarkedPdf('${t.pdfUrl}')">
                          ⬇ PDF
                        </button>
                      ` : ''}
                    </div>
                  ` : `
                    <button class="btn btn-outline" style="width:100%;" onclick="App.openCheckoutModal('test', '${currentSeries.id}', '${currentSeries.title}', ${currentSeries.price})">
                      🔒 Locked (Buy Series)
                    </button>
                  `}
                  ${isAdmin ? `
                  <div style="display:flex; gap:0.5rem; margin-top:0.6rem; border-top:1px dashed #e2e8f0; padding-top:0.6rem;">
                    <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem;" onclick="App.openEditModal('paid-test', '${t.id}', '${this.state.selectedPtsCategory}')">
                      ✏️ Edit
                    </button>
                    <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('paid-test', '${t.id}', '${this.state.selectedPtsCategory}')">
                      🗑️ Delete
                    </button>
                  </div>
                  ` : ''}
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      `}
    `;
  },

  selectPtsCategory(cat) {
    this.state.selectedPtsCategory = cat;
    this.renderPaidTestSeries();
  },

  // 5. E-Books
  // "E-Books: this is also our paid section I have one e-book"
  renderEbooks() {
    const container = document.getElementById('ebooks-list');
    if (!container) return;

    const breadcrumbHtml = `
      <div class="folder-breadcrumb" style="max-width:880px; margin:0 auto 1.25rem;">
        <span class="crumb-root">📁 Library_Vault</span>
        <span class="crumb-sep">›</span>
        <span>Official_Publications</span>
        <span class="crumb-sep">›</span>
        <span class="crumb-current">📚 Defence_Ebooks_Folder/</span>
        <span class="crumb-count">${(this.state.ebooks || []).length} Exclusive Titles</span>
      </div>
    `;

    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');
    container.innerHTML = breadcrumbHtml + this.state.ebooks.map(eb => {
      const isPurchased = this.state.user && (this.state.user.purchasedEbooks || []).includes(eb.id);
      return `
        <div class="content-card" style="max-width:880px; margin:0 auto; flex-direction:row; flex-wrap:wrap;">
          <img src="${eb.coverImage || '/uploads/banner.png'}" class="ebook-cover-img" alt="${eb.title} cover" loading="lazy" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='/uploads/banner.png'}else{this.onerror=null;this.style.visibility='hidden'}">
          <div class="content-card-body" style="flex:1; min-width:280px;">
            <span class="batch-badge" style="background:#ede9fe; color:#6d28d9;">Exclusive E-Book • ${eb.pages} Pages</span>
            <h3 style="font-size:1.35rem;">${eb.title}</h3>
            <p style="color:#64748b; font-size:0.9rem;">Author: <strong>${eb.author}</strong></p>
            <p>${eb.description}</p>
            <ul class="card-meta-list">
              ${(eb.features || []).map(f => `<li><span style="color:#7c3aed;">★</span> ${f}</li>`).join('')}
            </ul>
            <div class="card-pricing-row">
              <div class="price-box">
                <span class="current-price">₹${eb.price}</span>
                <span class="original-price">₹${eb.originalPrice}</span>
              </div>
              <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <button class="btn btn-outline" onclick="App.readEbookPreview('${eb.id}')">
                  👁️ Read Free Sample
                </button>
                ${isPurchased ? `
                  <button class="btn btn-defence" onclick="App.downloadWatermarkedPdf('${eb.pdfUrl}')">
                    ⬇ Download (Watermarked)
                  </button>
                ` : `
                  <button class="btn btn-primary" onclick="App.openCheckoutModal('ebook', '${eb.id}', '${eb.title}', ${eb.price})">
                    Buy Complete E-Book
                  </button>
                `}
              </div>
            </div>
            ${isAdmin ? `
            <div style="display:flex; gap:0.5rem; margin-top:0.75rem; border-top:1px dashed #e2e8f0; padding-top:0.6rem; width:100%;">
              <button class="btn btn-outline" style="flex:1; font-size:0.82rem; padding:0.4rem;" onclick="App.openEditModal('ebook', '${eb.id}')">
                ✏️ Edit E-Book
              </button>
              <button class="btn btn-outline" style="flex:1; font-size:0.82rem; padding:0.4rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('ebook', '${eb.id}')">
                🗑️ Delete E-Book
              </button>
            </div>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  },

  readEbookPreview(ebookId) {
    const eb = this.state.ebooks.find(e => e.id === ebookId);
    if (!eb) return;

    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = `Preview: ${eb.title}`;

    modalBody.innerHTML = `
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:1.5rem; max-height:400px; overflow-y:auto; line-height:1.6; white-space:pre-wrap; font-family:Georgia, serif; font-size:1rem; color:#1e293b;">
${eb.previewText || 'Sample preview chapter...'}
      </div>
      <div style="margin-top:1.5rem; text-align:right;">
        <button class="btn btn-primary" onclick="App.closeModal('generic-modal'); App.openCheckoutModal('ebook', '${eb.id}', '${eb.title}', ${eb.price});">
          Unlock Full 184-Page Book (₹${eb.price})
        </button>
      </div>
    `;
    this.openModal('generic-modal');
  },

  // 6. PYQ PDFs
  // "PYQ PDFs: (also pdf upload enable)"
  selectPyqCategory(cat) {
    this.state.selectedPyqCategory = cat;
    this.renderPyqs();
  },

  renderPyqs() {
    const navContainer = document.getElementById('pyqs-folder-nav');
    const crumbContainer = document.getElementById('pyqs-folder-breadcrumb');
    const container = document.getElementById('pyqs-list');
    if (!container) return;

    const allPyqs = this.state.pyqs || [];
    const afPyqs = allPyqs.filter(p => (p.exam || '').toLowerCase().includes('airforce'));
    const navyPyqs = allPyqs.filter(p => (p.exam || '').toLowerCase().includes('navy'));
    const icgPyqs = allPyqs.filter(p => (p.exam || '').toLowerCase().includes('coast guard') || (p.exam || '').toLowerCase().includes('icg'));
    const armyPyqs = allPyqs.filter(p => (p.exam || '').toLowerCase().includes('army'));

    const activeCat = this.state.selectedPyqCategory || 'all';

    let filtered = allPyqs;
    let folderLabel = 'All Previous Year Papers';
    let folderIcon = '📁';

    if (activeCat === 'airforce') {
      filtered = afPyqs;
      folderLabel = 'Indian Airforce Agniveer Vayu Folder';
      folderIcon = '✈️';
    } else if (activeCat === 'navy') {
      filtered = navyPyqs;
      folderLabel = 'Indian Navy SSR / MR Folder';
      folderIcon = '⚓';
    } else if (activeCat === 'icg') {
      filtered = icgPyqs;
      folderLabel = 'Indian Coast Guard (ICG) Folder';
      folderIcon = '🛡️';
    } else if (activeCat === 'army') {
      filtered = armyPyqs;
      folderLabel = 'Indian Army Agniveer GD Folder';
      folderIcon = '🎖️';
    }

    if (navContainer) {
      navContainer.innerHTML = `
        <button class="folder-tab-btn ${activeCat === 'all' ? 'active' : ''}" onclick="App.selectPyqCategory('all')">
          All PYQs Folder <span class="folder-tab-badge">${allPyqs.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'airforce' ? 'active' : ''}" onclick="App.selectPyqCategory('airforce')">
          Airforce Folder <span class="folder-tab-badge">${afPyqs.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'navy' ? 'active' : ''}" onclick="App.selectPyqCategory('navy')">
          Navy Folder <span class="folder-tab-badge">${navyPyqs.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'icg' ? 'active' : ''}" onclick="App.selectPyqCategory('icg')">
          Coast Guard Folder <span class="folder-tab-badge">${icgPyqs.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'army' ? 'active' : ''}" onclick="App.selectPyqCategory('army')">
          Army Folder <span class="folder-tab-badge">${armyPyqs.length}</span>
        </button>
      `;
    }

    if (crumbContainer) {
      crumbContainer.innerHTML = `
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 Vault_Archive</span>
          <span class="crumb-sep">›</span>
          <span>Previous_Year_Question_Papers</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">${folderIcon} ${folderLabel}/</span>
          <span class="crumb-count">${filtered.length} Question Papers Available</span>
        </div>
      `;
    }

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-folder-box" style="grid-column: 1 / -1;">
          <div style="font-size:2.5rem; margin-bottom:0.5rem;">📁</div>
          <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:0.35rem;">This PYQ Folder is Currently Empty</h4>
          <p style="color:#64748b; font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
            Official question papers for this defence exam category will be updated soon.
          </p>
          <button class="btn btn-outline" onclick="App.selectPyqCategory('all')">View All PYQs</button>
        </div>
      `;
      return;
    }

    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');
    container.innerHTML = filtered.map(p => `
      <div class="content-card">
        <div class="content-card-body">
          <span class="batch-badge" style="background:#ffedd5; color:#c2410c;">${p.exam} • Year ${p.year}</span>
          <h3>${p.title}</h3>
          <p>Official Memory-Based Question Paper with 100% verified solution explanations.</p>
          <ul class="card-meta-list">
            <li><span>📄</span> Pages: <strong>${p.pages}</strong></li>
            <li><span>💾</span> Size: <strong>${p.size}</strong></li>
            <li><span>🛡️</span> Watermark Protected</li>
          </ul>
          <div style="display:flex; gap:0.5rem; margin-top:auto;">
            <button class="btn btn-outline" style="flex:1;" onclick="App.previewPdf('${p.url}')">
              Preview
            </button>
            <button class="btn btn-defence" style="flex:1;" onclick="App.downloadWatermarkedPdf('${p.url}')">
              ⬇ Download
            </button>
          </div>
          ${isAdmin ? `
          <div style="display:flex; gap:0.5rem; margin-top:0.6rem; border-top:1px dashed #e2e8f0; padding-top:0.6rem;">
            <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem;" onclick="App.openEditModal('pyq', '${p.id}')">
              ✏️ Edit
            </button>
            <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('pyq', '${p.id}')">
              🗑️ Delete
            </button>
          </div>
          ` : ''}
        </div>
      </div>
    `).join('');
  },

  // 7. Syllabus
  // "Syllabus: this section pdf enable (i have syllabus pdfs)"
  selectSyllabusCategory(cat) {
    this.state.selectedSyllabusCategory = cat;
    this.renderSyllabus();
  },

  renderSyllabus() {
    const navContainer = document.getElementById('syllabus-folder-nav');
    const crumbContainer = document.getElementById('syllabus-folder-breadcrumb');
    const container = document.getElementById('syllabus-list');
    if (!container) return;

    const allSyllabus = this.state.syllabus || [];
    const afSyllabus = allSyllabus.filter(s => (s.exam || '').toLowerCase().includes('airforce'));
    const navySyllabus = allSyllabus.filter(s => (s.exam || '').toLowerCase().includes('navy'));
    const icgSyllabus = allSyllabus.filter(s => (s.exam || '').toLowerCase().includes('coast guard') || (s.exam || '').toLowerCase().includes('icg'));
    const armySyllabus = allSyllabus.filter(s => (s.exam || '').toLowerCase().includes('army'));

    const activeCat = this.state.selectedSyllabusCategory || 'all';

    let filtered = allSyllabus;
    let folderLabel = 'All Official Syllabus';
    let folderIcon = '📁';

    if (activeCat === 'airforce') {
      filtered = afSyllabus;
      folderLabel = 'Indian Airforce Official Syllabus Folder';
      folderIcon = '✈️';
    } else if (activeCat === 'navy') {
      filtered = navySyllabus;
      folderLabel = 'Indian Navy Official Syllabus Folder';
      folderIcon = '⚓';
    } else if (activeCat === 'icg') {
      filtered = icgSyllabus;
      folderLabel = 'Indian Coast Guard Official Syllabus Folder';
      folderIcon = '🛡️';
    } else if (activeCat === 'army') {
      filtered = armySyllabus;
      folderLabel = 'Indian Army Official Syllabus Folder';
      folderIcon = '🎖️';
    }

    if (navContainer) {
      navContainer.innerHTML = `
        <button class="folder-tab-btn ${activeCat === 'all' ? 'active' : ''}" onclick="App.selectSyllabusCategory('all')">
          All Syllabus Folder <span class="folder-tab-badge">${allSyllabus.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'airforce' ? 'active' : ''}" onclick="App.selectSyllabusCategory('airforce')">
          Airforce Folder <span class="folder-tab-badge">${afSyllabus.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'navy' ? 'active' : ''}" onclick="App.selectSyllabusCategory('navy')">
          Navy Folder <span class="folder-tab-badge">${navySyllabus.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'icg' ? 'active' : ''}" onclick="App.selectSyllabusCategory('icg')">
          Coast Guard Folder <span class="folder-tab-badge">${icgSyllabus.length}</span>
        </button>
        <button class="folder-tab-btn ${activeCat === 'army' ? 'active' : ''}" onclick="App.selectSyllabusCategory('army')">
          Army Folder <span class="folder-tab-badge">${armySyllabus.length}</span>
        </button>
      `;
    }

    if (crumbContainer) {
      crumbContainer.innerHTML = `
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 Vault_Archive</span>
          <span class="crumb-sep">›</span>
          <span>Official_Exam_Syllabus</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">${folderIcon} ${folderLabel}/</span>
          <span class="crumb-count">${filtered.length} Official Documents</span>
        </div>
      `;
    }

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-folder-box" style="grid-column: 1 / -1;">
          <div style="font-size:2.5rem; margin-bottom:0.5rem;">📋</div>
          <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:0.35rem;">This Syllabus Folder is Currently Empty</h4>
          <p style="color:#64748b; font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
            Official syllabus notifications and criteria will be added soon.
          </p>
          <button class="btn btn-outline" onclick="App.selectSyllabusCategory('all')">View All Syllabus</button>
        </div>
      `;
      return;
    }

    const isAdmin = !!(this.state.user && this.state.user.role === 'admin');
    container.innerHTML = filtered.map(s => `
      <div class="content-card">
        <div class="content-card-body">
          <span class="batch-badge" style="background:#e0e7ff; color:#3730a3;">${s.exam} Official</span>
          <h3>${s.title}</h3>
          <p>Complete topic-wise marks distribution, negative marking rules, and physical fitness criteria.</p>
          <ul class="card-meta-list">
            <li><span>📑</span> Exam Pattern & Marks Weightage</li>
            <li><span>📥</span> Downloadable Official PDF</li>
          </ul>
          <div style="display:flex; gap:0.5rem; margin-top:auto;">
            <button class="btn btn-outline" style="flex:1;" onclick="App.previewPdf('${s.url}')">
              Read Online
            </button>
            <button class="btn btn-primary" style="flex:1;" onclick="App.downloadWatermarkedPdf('${s.url}')">
              ⬇ Download PDF
            </button>
          </div>
          ${isAdmin ? `
          <div style="display:flex; gap:0.5rem; margin-top:0.6rem; border-top:1px dashed #e2e8f0; padding-top:0.6rem;">
            <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem;" onclick="App.openEditModal('syllabus', '${s.id}')">
              ✏️ Edit
            </button>
            <button class="btn btn-outline" style="flex:1; font-size:0.8rem; padding:0.35rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('syllabus', '${s.id}')">
              🗑️ Delete
            </button>
          </div>
          ` : ''}
        </div>
      </div>
    `).join('');
  },

  // 8. Social Links
  // "Social Links: YouTube चैनल, Telegram ग्रुप और Instagram के डायरेक्ट लिंक साथ में other registration sites के लिंक"
  renderSocialLinks() {
    const container = document.getElementById('social-links-container');
    if (!container) return;

    container.innerHTML = `
      <div class="folder-breadcrumb" style="margin-bottom:1.25rem;">
        <span class="crumb-root">📁 Directory</span>
        <span class="crumb-sep">›</span>
        <span>Official_Channels</span>
        <span class="crumb-sep">›</span>
        <span class="crumb-current">🌐 Social_Media_&_Registration_Portals/</span>
        <span class="crumb-count">Direct Links</span>
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1.25rem; margin-bottom:2.5rem;">
        <!-- YouTube -->
        <a href="https://www.youtube.com/@skcdefenceacademy" target="_blank" class="home-btn-card" style="text-decoration:none; border-color:#fee2e2;">
          <div class="card-icon-bubble" style="background:#fee2e2; color:#ef4444;">▶</div>
          <h3 style="color:#ef4444;">YouTube Official Channel</h3>
          <p>Daily live classes, GD preparation sessions, and exam strategy.</p>
          <span class="btn btn-primary" style="background:#ef4444; color:#fff; margin-top:0.75rem; font-size:0.8rem;">
            Subscribe Channel →
          </span>
        </a>

        <!-- Telegram -->
        <a href="https://t.me/skcdefenceacademy" target="_blank" class="home-btn-card" style="text-decoration:none; border-color:#e0f2fe;">
          <div class="card-icon-bubble" style="background:#e0f2fe; color:#0284c7;">✈</div>
          <h3 style="color:#0284c7;">Telegram Discussion Group</h3>
          <p>Instant PDF notes, daily quiz, and selection updates directly on Telegram.</p>
          <span class="btn btn-primary" style="background:#0284c7; color:#fff; margin-top:0.75rem; font-size:0.8rem;">
            Join Telegram →
          </span>
        </a>

        <!-- Instagram -->
        <a href="https://instagram.com/skcdefenceacademy" target="_blank" class="home-btn-card" style="text-decoration:none; border-color:#fce7f3;">
          <div class="card-icon-bubble" style="background:#fce7f3; color:#db2777;">📷</div>
          <h3 style="color:#db2777;">Instagram Official Page</h3>
          <p>Photos of selected heroes, motivational reels, and academy campus life.</p>
          <span class="btn btn-primary" style="background:#db2777; color:#fff; margin-top:0.75rem; font-size:0.8rem;">
            Follow Instagram →
          </span>
        </a>
      </div>

      <div class="view-header">
        <h2>🛡️ Official Armed Forces Registration & Candidate Portals</h2>
      </div>

      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(250px, 1fr)); gap:1rem;">
        <a href="https://agnipathvayu.cdac.in" target="_blank" class="content-card" style="text-decoration:none; padding:1.25rem;">
          <h4 style="color:#0a192f; margin-bottom:0.3rem;">✈️ Indian Airforce Portal</h4>
          <p style="font-size:0.85rem; color:#64748b;">agnipathvayu.cdac.in</p>
          <span style="font-size:0.8rem; color:#0284c7; font-weight:700; margin-top:0.5rem; display:inline-block;">Visit Official Portal →</span>
        </a>

        <a href="https://www.joinindiannavy.gov.in" target="_blank" class="content-card" style="text-decoration:none; padding:1.25rem;">
          <h4 style="color:#0a192f; margin-bottom:0.3rem;">⚓ Join Indian Navy</h4>
          <p style="font-size:0.85rem; color:#64748b;">joinindiannavy.gov.in</p>
          <span style="font-size:0.8rem; color:#0284c7; font-weight:700; margin-top:0.5rem; display:inline-block;">Visit Official Portal →</span>
        </a>

        <a href="https://joinindianarmy.nic.in" target="_blank" class="content-card" style="text-decoration:none; padding:1.25rem;">
          <h4 style="color:#0a192f; margin-bottom:0.3rem;">🎖️ Join Indian Army</h4>
          <p style="font-size:0.85rem; color:#64748b;">joinindianarmy.nic.in</p>
          <span style="font-size:0.8rem; color:#0284c7; font-weight:700; margin-top:0.5rem; display:inline-block;">Visit Official Portal →</span>
        </a>

        <a href="https://joinindiancoastguard.cdac.in" target="_blank" class="content-card" style="text-decoration:none; padding:1.25rem;">
          <h4 style="color:#0a192f; margin-bottom:0.3rem;">🧭 Indian Coast Guard</h4>
          <p style="font-size:0.85rem; color:#64748b;">joinindiancoastguard.cdac.in</p>
          <span style="font-size:0.8rem; color:#0284c7; font-weight:700; margin-top:0.5rem; display:inline-block;">Visit Official Portal →</span>
        </a>
      </div>
    `;
  },

  // 9. Phase-II (GD & SRT) - Priority Section
  // "Phase-II (GD & SRT): Our main Section on priority (in this we includes 02 Batches first one is Airforce GD +SRT & Second is AIRFORCE SRT Batch)"
  renderPhase2() {
    const container = document.getElementById('phase2-container');
    if (!container) return;

    const bGD = this.state.phase2Batches.find(b => b.id === 'phase2_gd_yt');
    const b1 = this.state.phase2Batches.find(b => b.id === 'phase2_1') || this.state.phase2Batches[0];
    const b2 = this.state.phase2Batches.find(b => b.id === 'phase2_2') || this.state.phase2Batches[1];

    const gdCount = (bGD && bGD.gdClasses) ? bGD.gdClasses.length : 3;
    const hasB1 = this.hasBatchAccess('phase2_1');
    const pendingB1 = this.isBatchPendingApproval('phase2_1');
    const hasB2 = this.hasBatchAccess('phase2_2');
    const pendingB2 = this.isBatchPendingApproval('phase2_2');

    container.innerHTML = `
      <div class="phase2-hero-card">
        <span class="batch-badge" style="background:#fef08a; color:#713f12;">TOP PRIORITY SECTION</span>
        <h3>Airforce Phase-II (GD & SRT) Intensive Mastery Program</h3>
        <p style="color:#cbd5e1; max-width:760px; font-size:0.95rem;">
          Phase-II is the crucial gateway to the final merit list! Master Group Discussion (GD) speaking fluency, English presentation, and conquer 45 Situation Reaction Test (SRT) problems under pressure.
        </p>
      </div>

      <div class="phase2-batches-grid">
        <!-- Dedicated Batch: Airforce GD YouTube Special Batch -->
        <div class="batch-box highlight" style="border: 2px solid #f59e0b; background: linear-gradient(180deg, #fffdf5 0%, #ffffff 100%);">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
            <span class="batch-badge" style="background:#f59e0b; color:#0a192f; font-weight:800;">
              ⭐ Daily YouTube Classes
            </span>
            <span style="font-size:0.75rem; background:#fee2e2; color:#dc2626; font-weight:700; padding:0.15rem 0.5rem; border-radius:12px;">
              ▶ ${gdCount} Lectures & PDFs
            </span>
          </div>
          <h3 style="font-size:1.3rem; color:#0a192f; margin:0.35rem 0;">AIRFORCE GD SPECIAL BATCH</h3>
          <p style="color:#475569; font-size:0.88rem; margin-bottom:1rem;">
            Special dedicated batch for Airforce Phase-II Group Discussion (GD). Watch daily YouTube lecture classes, follow speaking frameworks, and download official topic PDFs.
          </p>
          <ul class="card-meta-list" style="margin-bottom:1.5rem;">
            <li><span>✓</span> Daily YouTube Video Lectures & Live GD Demonstrations</li>
            <li><span>✓</span> Downloadable Class Notes & Speaking Phrasebook PDFs</li>
            <li><span>✓</span> Top 30+ Trending Defence GD Topics with English Scripts</li>
            <li><span>✓</span> 100% Free & Open Access to All Registered Students</li>
          </ul>
          <div class="card-pricing-row">
            <div class="price-box">
              <span class="current-price" style="color:#10b981;">FREE ACCESS</span>
              <span class="original-price">₹999</span>
            </div>
            <button class="btn btn-primary" style="background:#f59e0b; color:#0a192f; border:none; font-weight:800;" onclick="App.openGdBatchViewer()">
              📹 Open GD Classes & PDFs
            </button>
          </div>
        </div>

        <!-- Batch 1: Airforce GD + SRT Master Course -->
        <div class="batch-box highlight" style="border: 2px solid #0284c7; background: linear-gradient(180deg, #f0f9ff 0%, #ffffff 100%);">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
            <span class="batch-badge" style="background:#0284c7; color:#fff; font-weight:800;">
              ⭐ Flagship Program • Dual Mastery
            </span>
            <span style="font-size:0.75rem; background:#e0f2fe; color:#0369a1; font-weight:700; padding:0.15rem 0.5rem; border-radius:12px;">
              📁 60 CBT Mocks • 27 Lecture PDFs
            </span>
          </div>
          <h3 style="font-size:1.3rem; color:#0a192f; margin:0.35rem 0;">Airforce GD + SRT Special Batch</h3>
          <p style="color:#475569; font-size:0.88rem; margin-bottom:1rem;">
            Comprehensive Phase-II master program organized into PW-style dedicated sections: 60 full-length CBT HTML mock tests, 27 official lecture notes PDFs, YouTube classes, and top GD speaking scripts.
          </p>
          <ul class="card-meta-list" style="margin-bottom:1.5rem;">
            <li><span>✓</span> 🖥️ 60 Full-Length CBT SRT Mock Tests (35 Qs / 30 Mins Bilingual)</li>
            <li><span>✓</span> 📑 27 Official SRT Class PDFs (Classes 01 to 27 with Solved Examples)</li>
            <li><span>✓</span> 🗣️ Top 30+ Trending Defence GD Topics with English Scripts</li>
            <li><span>✓</span> 📹 Video Classes & Officer-Like-Qualities (OLQ) Evaluation</li>
          </ul>
          <div class="card-pricing-row">
            <div class="price-box">
              <span class="current-price">₹${b1 ? b1.price : 99}</span>
              <span class="original-price">₹${b1 ? b1.originalPrice : 499}</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              ${hasB1 ? `
                <button class="btn btn-defence" style="background:#0284c7; border:none; font-weight:800;" onclick="App.openPhase2Viewer('phase2_1', 'srt-mocks')">
                  ✓ Enter Classroom (Granted)
                </button>
              ` : (pendingB1 ? `
                <button class="btn btn-outline" style="border:1.5px solid #f59e0b; color:#d97706; background:#fffbeb; font-weight:800;" onclick="App.openPhase2Viewer('phase2_1', 'srt-mocks')">
                  ⏳ Pending Admin Permission
                </button>
              ` : `
                <button class="btn btn-primary" style="background:#0284c7; border:none; font-weight:800;" onclick="App.openCheckoutModal('course', 'phase2_1', 'Airforce GD + SRT Special Batch', ${b1 ? b1.price : 99})">
                  🔒 Join Batch (Request Access ₹${b1 ? b1.price : 99})
                </button>
              `)}
            </div>
          </div>
        </div>

        <!-- Batch 2: AIRFORCE SRT Batch -->
        <div class="batch-box highlight" style="border: 2px solid #10b981; background: linear-gradient(180deg, #f0fdf4 0%, #ffffff 100%);">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
            <span class="batch-badge" style="background:#10b981; color:#fff; font-weight:800;">
              ⭐ SRT Special • 60 CBTs + 27 PDFs
            </span>
            <span style="font-size:0.75rem; background:#dcfce7; color:#15803d; font-weight:700; padding:0.15rem 0.5rem; border-radius:12px;">
              📁 60 CBT Mocks • 27 PDFs
            </span>
          </div>
          <h3 style="font-size:1.3rem; color:#0a192f; margin:0.35rem 0;">AIRFORCE SRT Special Batch</h3>
          <p style="color:#475569; font-size:0.88rem; margin-bottom:1rem;">
            Dedicated Situation Reaction Test (SRT) specialization batch. Features 60 full-length CBT simulation tests, 27 official lecture notes PDFs, and psychological score assessment under 30-min time limits.
          </p>
          <ul class="card-meta-list" style="margin-bottom:1.5rem;">
            <li><span>✓</span> 🖥️ 60 Full-Length CBT SRT Mock Tests with Bilingual Engine</li>
            <li><span>✓</span> 📑 27 Official SRT Class PDFs (Classes 01 to 27 Solved Scenarios)</li>
            <li><span>✓</span> ⏱️ Strict 30-Minute Real Exam Environment & Instant Result</li>
            <li><span>✓</span> 🧠 Psychological Recommendation & 15 OLQ Assessment</li>
          </ul>
          <div class="card-pricing-row">
            <div class="price-box">
              <span class="current-price">₹${b2 ? b2.price : 49}</span>
              <span class="original-price">₹${b2 ? b2.originalPrice : 199}</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              ${hasB2 ? `
                <button class="btn btn-defence" style="background:#10b981; border:none; font-weight:800;" onclick="App.openPhase2Viewer('phase2_2', 'srt-mocks')">
                  ✓ Enter SRT Classroom (Granted)
                </button>
              ` : (pendingB2 ? `
                <button class="btn btn-outline" style="border:1.5px solid #f59e0b; color:#d97706; background:#fffbeb; font-weight:800;" onclick="App.openPhase2Viewer('phase2_2', 'srt-mocks')">
                  ⏳ Pending Admin Permission
                </button>
              ` : `
                <button class="btn btn-primary" style="background:#10b981; border:none; font-weight:800;" onclick="App.openCheckoutModal('course', 'phase2_2', 'AIRFORCE SRT Special Batch', ${b2 ? b2.price : 49})">
                  🔒 Join Batch (Request Access ₹${b2 ? b2.price : 49})
                </button>
              `)}
            </div>
          </div>
        </div>
      </div>
    `;
  },

  openGdBatchViewer() {
    const bGD = (this.state.phase2Batches || []).find(b => b.id === 'phase2_gd_yt');
    const classes = (bGD && bGD.gdClasses) ? bGD.gdClasses : [];
    const modalBody = document.getElementById('generic-modal-body');
    const isAdmin = this.state.user && this.state.user.role === 'admin';
    document.getElementById('generic-modal-title').innerText = 'AIRFORCE GD SPECIAL BATCH • Daily Classes & PDFs';

    modalBody.innerHTML = `
      <div class="gd-batch-viewer">
        <!-- Top Info Header -->
        <div style="background:linear-gradient(135deg, #0a192f 0%, #1e3a8a 100%); color:#fff; padding:1.25rem; border-radius:12px; margin-bottom:1.25rem; border:1.5px solid #f59e0b;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
            <div>
              <span style="background:#f59e0b; color:#0a192f; font-weight:800; font-size:0.72rem; padding:0.2rem 0.5rem; border-radius:4px; text-transform:uppercase;">
                OFFICIAL YOUTUBE BATCH
              </span>
              <h3 style="font-size:1.25rem; margin:0.35rem 0 0.2rem; color:#fff;">Airforce Phase-II Group Discussion (GD) Classes</h3>
              <p style="font-size:0.85rem; color:#cbd5e1; margin:0;">Daily YouTube video lectures by SKC Defence Academy instructors with official lecture notes and speaking PDFs.</p>
            </div>
            ${isAdmin ? `
              <button class="btn btn-primary" style="font-size:0.82rem; background:#f59e0b; color:#0a192f; font-weight:800;" onclick="App.closeModal('generic-modal'); App.switchAdminTab('gd-classes'); App.navigateTo('admin-panel');">
                + Upload New Class
              </button>
            ` : ''}
          </div>
        </div>

        <!-- Folder Breadcrumb -->
        <div class="folder-breadcrumb">
          <span class="crumb-root">📁 Phase2_Vault</span>
          <span class="crumb-sep">›</span>
          <span>Airforce_GD_Special_Batch</span>
          <span class="crumb-sep">›</span>
          <span class="crumb-current">📹 Daily_YouTube_Classes_&_PDFs/</span>
          <span class="crumb-count">${classes.length} Published Classes</span>
        </div>

        <!-- Published Classes List or Clean Empty State -->
        <div style="display:flex; flex-direction:column; gap:1.15rem;">
          ${classes.length === 0 ? `
            <div class="empty-folder-box">
              <div style="font-size:2.5rem; margin-bottom:0.5rem;">📹</div>
              <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:0.35rem;">No GD Classes Uploaded Yet</h4>
              <p style="color:#64748b; font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
                Coaching Admin will upload daily YouTube video lectures and study notes here. All published classes will appear here instantly.
              </p>
              ${isAdmin ? `
                <button class="btn btn-primary" style="padding:0.6rem 1.25rem; font-weight:700;" onclick="App.closeModal('generic-modal'); App.switchAdminTab('gd-classes'); App.navigateTo('admin-panel');">
                  + Upload First GD Class
                </button>
              ` : ''}
            </div>
          ` : classes.map((c, idx) => `
            <div class="gd-class-card">
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
                <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
                  <span style="background:#ef4444; color:#fff; font-weight:800; font-size:0.72rem; padding:0.2rem 0.5rem; border-radius:4px; display:inline-flex; align-items:center; gap:0.25rem;">
                    ▶ YouTube Class
                  </span>
                  <span style="background:#e0f2fe; color:#0369a1; font-weight:700; font-size:0.72rem; padding:0.2rem 0.5rem; border-radius:4px;">
                    ${c.topic || 'GD Topic'}
                  </span>
                </div>
                <span style="font-size:0.75rem; color:#64748b;">📅 Uploaded: ${c.date || 'Recent'}</span>
              </div>

              <!-- Responsive Media Layout (200px on desktop, 1-col on mobile) -->
              <div class="gd-card-media-layout">
                <!-- Thumbnail -->
                <div class="gd-card-thumb-container" onclick="App.playVideoModal('${c.youtubeId}', '${c.title.replace(/'/g, "\\'")}')">
                  <img src="${c.thumbnail || c.hqThumbnail || ('https://img.youtube.com/vi/' + (c.youtubeId || '') + '/hqdefault.jpg')}" alt="${(c.title || 'GD Class').replace(/"/g, '')}" class="yt-thumb-img" loading="lazy" decoding="async" onerror="if(this.dataset.fb!=='hq'&&'${c.youtubeId}'){this.dataset.fb='hq';this.src='https://img.youtube.com/vi/${c.youtubeId}/hqdefault.jpg'}else if(this.dataset.fb!=='logo'){this.dataset.fb='logo';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
                  <div class="gd-card-thumb-overlay">
                    <div class="gd-card-play-icon">▶</div>
                  </div>
                </div>

                <!-- Info -->
                <div style="width:100%;">
                  <h4 style="font-size:1.05rem; color:#0a192f; margin-bottom:0.4rem; font-weight:700; line-height:1.35;">${c.title}</h4>
                  <p style="font-size:0.85rem; color:#475569; margin-bottom:0.6rem; line-height:1.4;">${c.notes || 'Official discussion points, speaking framework, and arguments.'}</p>
                  
                  <div style="display:inline-flex; align-items:center; gap:0.5rem; font-size:0.82rem; color:#1e293b; background:#f1f5f9; padding:0.35rem 0.65rem; border-radius:6px; flex-wrap:wrap;">
                    <span>📄 <strong>PDF Notes:</strong> ${c.pdfTitle || 'Class Lecture Notes.pdf'}</span>
                    <span style="color:#64748b;">(${c.pdfSize || '3.5 MB'})</span>
                  </div>
                </div>
              </div>

              <!-- Action Buttons -->
              <div class="gd-card-actions-row">
                <button class="btn btn-secondary" style="background:#fee2e2; color:#dc2626; border:1px solid #fca5a5; font-size:0.82rem;" onclick="App.playVideoModal('${c.youtubeId}', '${c.title.replace(/'/g, "\\'")}')">
                  ▶ Watch Class on YouTube
                </button>
                <button class="btn btn-defence" style="font-size:0.82rem;" onclick="App.downloadWatermarkedPdf('${c.pdfUrl || '/uploads/pdfs/phase2_gd_guide.pdf'}')">
                  📥 Download Class PDF Notes
                </button>
                ${isAdmin ? `
                  <button class="btn btn-outline" style="color:#ef4444; border-color:#fca5a5; font-size:0.82rem;" onclick="App.deleteGdClass('${c.id}')">
                    🗑️ Delete
                  </button>
                ` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    this.openModal('generic-modal');
  },

  openPhase2Viewer(batchId = 'phase2_1', activeFolder = 'srt-mocks') {
    this.closeModal('generic-modal');
    this.state.activePhase2BatchId = batchId;
    this.state.activePhase2Folder = activeFolder || 'srt-mocks';
    this.navigateTo('phase2-classroom');
  },

  renderPhase2Classroom() {
    const batchId = this.state.activePhase2BatchId || 'phase2_1';
    let activeFolder = this.state.activePhase2Folder || 'srt-mocks';
    const batch = (this.state.phase2Batches || []).find(b => b.id === batchId) || (this.state.phase2Batches || [])[0];
    const container = document.getElementById('phase2-classroom-container');
    if (!batch || !container) return;

    const breadcrumbTag = document.getElementById('phase2-classroom-breadcrumb-tag');
    if (breadcrumbTag) breadcrumbTag.innerText = `${batch.title} • Classroom`;
    const isAdmin = this.state.user && this.state.user.role === 'admin';

    // STRICT OWNER GATE: Access only if admin has granted permission!
    if (!this.hasBatchAccess(batchId) && batchId !== 'phase2_gd_yt') {
      const isPending = this.isBatchPendingApproval(batchId);
      const user = this.state.user;
      const userName = user ? user.name : 'Candidate';
      const userPhone = user ? (user.phone || '') : '';
      const batchPrice = batch.price || (batchId === 'phase2_2' ? 49 : 99);

      container.innerHTML = `
        <div style="max-width:720px; margin:2rem auto; background:#ffffff; border:2px solid ${isPending ? '#f59e0b' : '#ef4444'}; border-radius:14px; padding:2rem; box-shadow:0 10px 25px rgba(0,0,0,0.08); text-align:center;">
          <div style="width:72px; height:72px; margin:0 auto 1rem; border-radius:50%; background:${isPending ? '#fef3c7' : '#fee2e2'}; display:flex; align-items:center; justify-content:center; font-size:2.2rem;">
            ${isPending ? '⏳' : '🔒'}
          </div>
          
          <span class="batch-badge" style="background:${isPending ? '#fef3c7' : '#fee2e2'}; color:${isPending ? '#b45309' : '#dc2626'}; font-weight:800; font-size:0.82rem; padding:0.3rem 0.8rem; border-radius:20px;">
            ${isPending ? '⏳ ACCESS STATUS: PENDING ADMIN PERMISSION' : '🔒 EXCLUSIVE BATCH: PERMISSION REQUIRED'}
          </span>

          <h3 style="font-size:1.45rem; color:#0a192f; margin:1rem 0 0.5rem; font-weight:800;">
            ${batch.title}
          </h3>

          <p style="color:#475569; font-size:0.95rem; line-height:1.6; max-width:580px; margin:0 auto 1.5rem;">
            ${isPending ? `
              आपका इस बैच में शामिल होने का अनुरोध प्राप्त हो चुका है। डायरेक्टर <strong>शुभम सर (Shubham Sir)</strong> द्वारा वेरिफिकेशन और परमिशन देने के बाद ही यह क्लासरूम खुलेगी।
            ` : `
              इस प्रीमियम क्लासरूम में <strong>60 फुल-लेंथ CBT सिमुलेशन टेस्ट</strong>, <strong>27 क्लास नोट्स PDFs</strong> और विशेष सामग्री शामिल है। इस बैच में कोई भी छात्र बिना डायरेक्टर / एडमिन की अनुमति के प्रवेश नहीं कर सकता।
            `}
          </p>

          ${isPending ? `
            <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:1rem 1.25rem; margin-bottom:1.5rem; text-align:left; font-size:0.88rem; color:#92400e;">
              <div style="font-weight:800; margin-bottom:0.25rem;">📌 आपका अनुरोध विवरण (Under Review):</div>
              <div>• <strong>Student Name:</strong> ${userName}</div>
              ${userPhone ? `<div>• <strong>Mobile Number:</strong> ${userPhone}</div>` : ''}
              <div>• <strong>Batch:</strong> ${batch.title} (₹${batchPrice})</div>
              <div>• <strong>Status:</strong> <span style="background:#fef3c7; color:#b45309; padding:2px 8px; border-radius:4px; font-weight:700;">Admin Approval Pending</span></div>
            </div>

            <div style="display:flex; gap:0.75rem; justify-content:center; flex-wrap:wrap;">
              <a href="https://wa.me/919876543210?text=Hello%20Shubham%20Sir,%20I%20have%20submitted%20my%20join%20request%20for%20${encodeURIComponent(batch.title)}.%20Please%20grant%20my%20permission.%20Name:%20${encodeURIComponent(userName)}%20Phone:%20${encodeURIComponent(userPhone)}" target="_blank" class="btn btn-primary" style="background:#25D366; border-color:#25D366; font-weight:800; padding:0.75rem 1.5rem; display:inline-flex; align-items:center; gap:0.5rem; text-decoration:none;">
                💬 Request Permission on WhatsApp
              </a>
              <button class="btn btn-outline" style="font-weight:700; padding:0.75rem 1.25rem;" onclick="App.navigateTo('phase2')">
                ← Back to Phase-II Batches
              </button>
            </div>
          ` : `
            <div style="display:flex; gap:0.75rem; justify-content:center; flex-wrap:wrap;">
              <button class="btn btn-primary" style="background:#0284c7; border:none; font-weight:800; padding:0.75rem 1.5rem;" onclick="App.openCheckoutModal('course', '${batch.id}', '${batch.title}', ${batchPrice})">
                💳 Join Batch & Submit Request (₹${batchPrice})
              </button>
              <a href="https://wa.me/919876543210?text=Hello%20Shubham%20Sir,%20I%20want%20to%20join%20${encodeURIComponent(batch.title)}.%20Please%20guide%20me." target="_blank" class="btn btn-outline" style="border-color:#25D366; color:#15803d; font-weight:700; padding:0.75rem 1.25rem; display:inline-flex; align-items:center; gap:0.4rem; text-decoration:none;">
                💬 Inquire on WhatsApp
              </a>
              <button class="btn btn-secondary" style="font-weight:700; padding:0.75rem 1.25rem;" onclick="App.navigateTo('phase2')">
                ← Back to Batches
              </button>
            </div>
          `}
        </div>
      `;
      return;
    }

    const videos = batch.youtubeVideos || [];
    const pdfs = batch.classPdfs || [];
    const topics = batch.gdTopics || [];
    const srtPdfs = batch.srtClassPdfs || [];
    const srtMocks = batch.srtMockTests || [];

    const isPhase2_1 = batch.id === 'phase2_1';
    const isPhase2_2 = batch.id === 'phase2_2';

    container.innerHTML = `
      <div class="phase2-folder-viewer">
        <!-- Banner Header (PhysicsWallah Batch Classroom Style) -->
        <div style="background:linear-gradient(135deg, #0a192f 0%, #1e3a8a 100%); color:#fff; padding:1.25rem 1.4rem; border-radius:12px; margin-bottom:1.25rem; border:1.5px solid ${isPhase2_2 ? '#10b981' : '#38bdf8'};">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem;">
            <div>
              <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.35rem; flex-wrap:wrap;">
                <span style="background:${isPhase2_2 ? '#10b981' : '#38bdf8'}; color:#0a192f; font-weight:800; font-size:0.72rem; padding:0.2rem 0.55rem; border-radius:4px; text-transform:uppercase;">
                  ${isPhase2_2 ? '🎯 AIRFORCE SRT SPECIAL BATCH' : '⭐ AIRFORCE GD + SRT MASTER BATCH'}
                </span>
                <span style="background:rgba(255,255,255,0.15); color:#fff; font-size:0.72rem; font-weight:700; padding:0.2rem 0.5rem; border-radius:4px;">
                  PW-Style Smart Classroom
                </span>
              </div>
              <h3 style="font-size:1.3rem; margin:0 0 0.35rem; color:#fff; font-weight:800;">${batch.title}</h3>
              <p style="font-size:0.85rem; color:#cbd5e1; margin:0 0 0.6rem; max-width:650px;">
                ${batch.description || 'Complete Phase-II preparation with 60 CBT simulation tests, 27 lecture notes PDFs, and structured discussion frameworks.'}
              </p>
              <div style="display:flex; gap:0.5rem; flex-wrap:wrap; font-size:0.78rem;">
                <span style="background:rgba(56,189,248,0.2); color:#7dd3fc; padding:0.2rem 0.55rem; border-radius:6px; font-weight:700;">
                  🖥️ ${srtMocks.length} CBT Mocks
                </span>
                <span style="background:rgba(245,158,11,0.2); color:#fcd34d; padding:0.2rem 0.55rem; border-radius:6px; font-weight:700;">
                  📑 ${srtPdfs.length} Lecture PDFs
                </span>
                ${videos.length > 0 ? `
                  <span style="background:rgba(239,68,68,0.2); color:#fca5a5; padding:0.2rem 0.55rem; border-radius:6px; font-weight:700;">
                    📹 ${videos.length} Video Classes
                  </span>
                ` : ''}
                ${topics.length > 0 ? `
                  <span style="background:rgba(16,185,129,0.2); color:#6ee7b7; padding:0.2rem 0.55rem; border-radius:6px; font-weight:700;">
                    🗣️ ${topics.length} GD Scripts
                  </span>
                ` : ''}
              </div>
            </div>

            ${isAdmin ? `
              <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <button class="btn btn-primary" style="font-size:0.8rem; background:#38bdf8; color:#0a192f; font-weight:800;" onclick="App.toggleBatchUpload('video')">
                  + 📹 Add Video
                </button>
                <button class="btn btn-primary" style="font-size:0.8rem; background:#f59e0b; color:#0a192f; font-weight:800;" onclick="App.toggleBatchUpload('pdf')">
                  + 📑 Upload PDF
                </button>
              </div>
            ` : ''}
          </div>
        </div>

        <!-- Admin Inline Upload Container for Video -->
        ${isAdmin ? `
          <div id="batch-yt-upload-panel" style="display:none; background:#ffffff; border:1.5px solid #38bdf8; border-radius:10px; padding:1.25rem; margin-bottom:1.25rem; box-shadow:0 4px 12px rgba(0,0,0,0.08);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.75rem;">
              <h4 style="color:#0a192f; margin:0; font-size:1.05rem;">📹 Add New Video Link to YouTube Classes Folder</h4>
              <button type="button" class="btn btn-outline" style="padding:0.2rem 0.5rem; font-size:0.75rem;" onclick="App.toggleBatchUpload('video')">✕ Close</button>
            </div>
            <form id="form-batch-video" onsubmit="App.handleBatchUploadVideo(event, '${batch.id}')">
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
                <div>
                  <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">Video Title *</label>
                  <input type="text" id="batch-yt-title" required placeholder="e.g. Airforce GD Class 05: Cyber Warfare in Armed Forces" style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
                </div>
                <div>
                  <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">GD / SRT Topic Name *</label>
                  <input type="text" id="batch-yt-topic" required placeholder="e.g. Technology & Security" style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
                </div>
              </div>
              <div style="margin-bottom:0.75rem;">
                <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">YouTube URL / Video Link *</label>
                <input type="text" id="batch-yt-url" oninput="App.previewYoutubeThumbnail('batch')" required placeholder="e.g. https://www.youtube.com/watch?v=... or https://youtu.be/..." style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
                <div id="batch-yt-preview-box" style="display:none; margin-top:0.6rem; background:#f0fdf4; border:1.5px solid #86efac; border-radius:8px; padding:0.75rem;"></div>
              </div>
              <div style="margin-bottom:0.75rem;">
                <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">Discussion Summary / Speaking Notes (Optional)</label>
                <textarea id="batch-yt-notes" rows="2" placeholder="Key speaking arguments, framework, and discussion tips for students..." style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;"></textarea>
              </div>
              <button type="submit" id="btn-submit-batch-video" class="btn btn-primary" style="background:#0284c7; font-weight:700; padding:0.55rem 1.25rem; font-size:0.88rem;">
                💾 Save Video to Folder (Permanent)
              </button>
            </form>
          </div>
        ` : ''}

        <!-- Admin Inline Upload Container for PDF -->
        ${isAdmin ? `
          <div id="batch-pdf-upload-panel" style="display:none; background:#ffffff; border:1.5px solid #f59e0b; border-radius:10px; padding:1.25rem; margin-bottom:1.25rem; box-shadow:0 4px 12px rgba(0,0,0,0.08);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.75rem;">
              <h4 style="color:#0a192f; margin:0; font-size:1.05rem;">📑 Upload New Notes PDF to Study Materials Folder</h4>
              <button type="button" class="btn btn-outline" style="padding:0.2rem 0.5rem; font-size:0.75rem;" onclick="App.toggleBatchUpload('pdf')">✕ Close</button>
            </div>
            <form id="form-batch-pdf" onsubmit="App.handleBatchUploadPdf(event, '${batch.id}')">
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:0.75rem; margin-bottom:0.75rem;">
                <div>
                  <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">PDF Document Title *</label>
                  <input type="text" id="batch-pdf-title" required placeholder="e.g. Airforce GD Speaking Script & 50 Solved Topics.pdf" style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
                </div>
                <div>
                  <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">Topic / Subject</label>
                  <input type="text" id="batch-pdf-topic" placeholder="e.g. Phase-II GD Speaking Notes" style="width:100%; padding:0.5rem 0.75rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
                </div>
              </div>
              <div style="margin-bottom:0.75rem;">
                <label style="display:block; font-size:0.8rem; font-weight:700; color:#334155; margin-bottom:0.25rem;">Select PDF File from Device</label>
                <input type="file" id="batch-pdf-file" accept=".pdf" style="width:100%; padding:0.45rem; border:1px solid #cbd5e1; border-radius:6px; background:#f8fafc; font-size:0.85rem;">
                <span style="font-size:0.75rem; color:#64748b;">Leave file empty to attach standard Phase-II GD Speaking Guide PDF.</span>
              </div>
              <button type="submit" id="btn-submit-batch-pdf" class="btn btn-primary" style="background:#f59e0b; color:#0a192f; font-weight:800; padding:0.55rem 1.25rem; font-size:0.88rem;">
                💾 Save PDF to Folder (Permanent)
              </button>
            </form>
          </div>
        ` : ''}

        <!-- PW-Style Classroom Navigation Tabs -->
        <div class="folder-nav-tabs">
          <button class="folder-tab-btn ${activeFolder === 'srt-mocks' ? 'active' : ''}" onclick="App.openPhase2Viewer('${batch.id}', 'srt-mocks')">
            🖥️ SRT CBT Mock Tests <span class="folder-tab-badge">${srtMocks.length}</span>
          </button>
          <button class="folder-tab-btn ${activeFolder === 'srt-pdfs' ? 'active' : ''}" onclick="App.openPhase2Viewer('${batch.id}', 'srt-pdfs')">
            📑 SRT Class PDFs (01-27) <span class="folder-tab-badge">${srtPdfs.length}</span>
          </button>
          <button class="folder-tab-btn ${activeFolder === 'youtube' ? 'active' : ''}" onclick="App.openPhase2Viewer('${batch.id}', 'youtube')">
            📹 Video Lectures <span class="folder-tab-badge">${videos.length}</span>
          </button>
          ${topics.length > 0 ? `
            <button class="folder-tab-btn ${activeFolder === 'topics' ? 'active' : ''}" onclick="App.openPhase2Viewer('${batch.id}', 'topics')">
              🗣️ GD Master Scripts <span class="folder-tab-badge">${topics.length}</span>
            </button>
          ` : ''}
          <button class="folder-tab-btn ${activeFolder === 'srt-engine' ? 'active' : ''}" onclick="App.openPhase2Viewer('${batch.id}', 'srt-engine')">
            🎯 Quick SRT Simulator
          </button>
        </div>

        <!-- 1. TAB: SRT CBT MOCK TESTS (PW TEST SERIES FORMAT) -->
        ${activeFolder === 'srt-mocks' ? `
          <div class="folder-view-pane">
            <div class="folder-breadcrumb">
              <span>📁 Classroom_Vault</span>
              <span>›</span>
              <span>${batch.title.replace(/\s+/g, '_')}</span>
              <span>›</span>
              <span style="color:#0284c7; font-weight:700;">🖥️ SRT_CBT_Mock_Tests/</span>
              <span class="crumb-count">${srtMocks.length} Online Tests Available</span>
            </div>

            <!-- Search Bar -->
            <div class="pw-search-box">
              <span>🔍</span>
              <input type="text" placeholder="Search SRT Mock Tests by number or keyword (e.g. Mock 01, Mock 10)..." oninput="App.filterCards(this.value, 'srt-mocks-grid')">
            </div>

            <div id="srt-mocks-grid" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:1.15rem;">
              ${srtMocks.map(m => `
                <div class="pw-test-card" data-title="${m.title.toLowerCase()} mock ${m.testNo} cbt">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem;">
                    <span class="test-num-badge">
                      🎯 MOCK TEST ${String(m.testNo).padStart(2, '0')}
                    </span>
                    <span class="pw-meta-pill pw-pill-green">🟢 Live CBT</span>
                  </div>

                  <h4 style="font-size:1.08rem; color:#0f172a; margin:0.15rem 0; font-weight:800; line-height:1.35;">
                    ${m.title}
                  </h4>

                  <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-bottom:0.25rem;">
                    <span class="pw-meta-pill pw-pill-blue">⏱️ ${m.duration} Mins</span>
                    <span class="pw-meta-pill pw-pill-purple">❓ ${m.questions} Scenarios</span>
                    <span class="pw-meta-pill pw-pill-amber">🎯 Marking: ${m.marking}</span>
                    <span class="pw-meta-pill pw-pill-rose">🌐 Bilingual (Hindi/Eng)</span>
                  </div>

                  <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:auto; padding-top:0.65rem; border-top:1px solid #f1f5f9;">
                    <button class="btn btn-primary" style="flex:1; min-width:140px; font-size:0.85rem; font-weight:800; background:#0284c7; border:none; padding:0.55rem 0.9rem;" onclick="App.launchCbtMockTest('${m.url}', '${m.title.replace(/'/g, "\\'")}')">
                      🚀 Start CBT Simulation
                    </button>
                    <a href="${m.url}" target="_blank" class="btn btn-secondary" style="font-size:0.82rem; padding:0.55rem 0.85rem; text-decoration:none; display:inline-flex; align-items:center; gap:0.25rem;" title="Open in Dedicated Tab">
                      ⛶ Fullscreen
                    </a>
                    <a href="${m.url}" download="${m.title.replace(/\s+/g, '_')}.html" class="btn btn-outline" style="font-size:0.82rem; padding:0.55rem 0.75rem; text-decoration:none;" title="Download HTML for offline use">
                      📥 Save
                    </a>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- 2. TAB: SRT CLASS QUIZZES & LECTURE PDFS (PW DPP & NOTES FORMAT) -->
        ${activeFolder === 'srt-pdfs' ? `
          <div class="folder-view-pane">
            <div class="folder-breadcrumb">
              <span>📁 Classroom_Vault</span>
              <span>›</span>
              <span>${batch.title.replace(/\s+/g, '_')}</span>
              <span>›</span>
              <span style="color:#f59e0b; font-weight:700;">📑 SRT_Class_Quizzes_&_PDFs/</span>
              <span class="crumb-count">${srtPdfs.length} Classes (${srtPdfs.length} Quizzes & PDFs)</span>
            </div>

            <!-- Search Bar -->
            <div class="pw-search-box">
              <span>🔍</span>
              <input type="text" placeholder="Search ${srtPdfs.length} Class Quizzes & PDFs (e.g. Class 05, Class 30, Leadership)..." oninput="App.filterCards(this.value, 'srt-pdfs-list')">
            </div>

            <div id="srt-pdfs-list" style="display:flex; flex-direction:column; gap:0.95rem;">
              ${srtPdfs.map(p => `
                <div class="pw-lecture-card" data-title="${p.title.toLowerCase()} class ${p.classNo} quiz test">
                  <div style="display:flex; align-items:center; gap:0.85rem; flex:1; min-width:240px;">
                    <span class="pw-class-index-tag">CLASS ${String(p.classNo).padStart(2, '0')}</span>
                    <div style="overflow:hidden;">
                      <strong style="color:#0f172a; font-size:1rem; display:block; line-height:1.4;">${p.title}</strong>
                      <div style="display:flex; gap:0.4rem; font-size:0.75rem; color:#64748b; margin-top:0.35rem; flex-wrap:wrap;">
                        <span class="pw-meta-pill pw-pill-green">🎯 15 Scenarios Quiz</span>
                        <span class="pw-meta-pill pw-pill-blue">⏱️ 15 Mins Timed</span>
                        <span class="pw-meta-pill pw-pill-rose">📄 ${p.size} PDF</span>
                        <span class="pw-meta-pill pw-pill-amber">📑 ${p.pages} Pages</span>
                        <span class="pw-meta-pill pw-pill-purple">🛡️ Watermarked</span>
                      </div>
                    </div>
                  </div>

                  <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center;">
                    <button class="btn btn-primary" style="padding:0.5rem 1.15rem; font-size:0.85rem; font-weight:800; background:#10b981; border:none; box-shadow:0 2px 8px rgba(16,185,129,0.3);" onclick="App.launchClassQuiz('${batch.id}', ${p.classNo})">
                      🎯 Start Class Quiz
                    </button>
                    <button class="btn btn-outline" style="padding:0.45rem 0.85rem; font-size:0.82rem;" onclick="App.previewPdf('${p.url}')">
                      👁️ Preview PDF
                    </button>
                    <button class="btn btn-defence" style="padding:0.45rem 0.95rem; font-size:0.82rem; font-weight:700;" onclick="App.downloadWatermarkedPdf('${p.url}')">
                      📥 Download PDF
                    </button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- 3. TAB: YOUTUBE VIDEO CLASSES -->
        ${activeFolder === 'youtube' ? `
          <div class="folder-view-pane">
            <div class="folder-breadcrumb">
              <span>📁 Classroom_Vault</span>
              <span>›</span>
              <span>${batch.title.replace(/\s+/g, '_')}</span>
              <span>›</span>
              <span style="color:#ef4444; font-weight:700;">📹 Video_Lectures/</span>
              <span class="crumb-count">${videos.length} Lectures</span>
            </div>

            ${videos.length === 0 ? `
              <div class="empty-folder-box">
                <div style="font-size:2.5rem; margin-bottom:0.5rem;">📹</div>
                <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:0.35rem;">No Video Lectures Uploaded Yet</h4>
                <p style="color:#64748b; font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
                  Daily YouTube video classes by SKC Defence Academy instructors will appear here.
                </p>
                ${isAdmin ? `
                  <button class="btn btn-primary" style="padding:0.6rem 1.25rem; font-weight:700;" onclick="App.toggleBatchUpload('video')">
                    + Add Video Link
                  </button>
                ` : ''}
              </div>
            ` : `
              <div style="display:flex; flex-direction:column; gap:1.15rem;">
                ${videos.map(v => `
                  <div class="folder-item-card">
                    <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.5rem; flex-wrap:wrap;">
                      <span style="background:#ef4444; color:#fff; font-size:0.72rem; font-weight:800; padding:0.15rem 0.45rem; border-radius:4px;">▶ Lecture Video</span>
                      <span style="background:#e0f2fe; color:#0369a1; font-size:0.72rem; font-weight:700; padding:0.15rem 0.45rem; border-radius:4px;">${v.topic || 'Strategy'}</span>
                      <span style="font-size:0.75rem; color:#64748b; margin-left:auto;">📅 ${v.date || 'Official Class'}</span>
                    </div>

                    <div class="gd-card-media-layout">
                      <div class="gd-card-thumb-container" onclick="App.playVideoModal('${v.youtubeId}', '${v.title.replace(/'/g, "\\'")}')">
                        <img src="${v.thumbnail || v.hqThumbnail || ('https://img.youtube.com/vi/' + (v.youtubeId || '') + '/hqdefault.jpg')}" alt="${(v.title || 'Video Lecture').replace(/"/g, '')}" class="yt-thumb-img" loading="lazy" decoding="async" onerror="if(this.dataset.fb!=='hq'&&'${v.youtubeId}'){this.dataset.fb='hq';this.src='https://img.youtube.com/vi/${v.youtubeId}/hqdefault.jpg'}else if(this.dataset.fb!=='logo'){this.dataset.fb='logo';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
                        <div class="gd-card-thumb-overlay">
                          <div class="gd-card-play-icon">▶</div>
                        </div>
                      </div>

                      <div style="width:100%;">
                        <h4 style="font-size:1.02rem; color:#0a192f; margin-bottom:0.35rem; font-weight:700; line-height:1.35;">${v.title}</h4>
                        <p style="font-size:0.83rem; color:#475569; margin-bottom:0.65rem; line-height:1.4;">${v.notes || 'Official discussion points, speaking framework, and psychological breakdown.'}</p>
                      </div>
                    </div>

                    <div class="gd-card-actions-row">
                      <button class="btn btn-secondary" style="background:#fee2e2; color:#dc2626; border:1px solid #fca5a5; font-size:0.8rem; padding:0.45rem 0.85rem;" onclick="App.playVideoModal('${v.youtubeId}', '${v.title.replace(/'/g, "\\'")}')">
                        ▶ Watch Video Class
                      </button>
                      ${isAdmin ? `
                        <button class="btn btn-outline" style="color:#ef4444; border-color:#fca5a5; font-size:0.8rem; padding:0.45rem 0.75rem;" onclick="App.deleteBatchVideo('${batch.id}', '${v.id}')">
                          🗑️ Delete
                        </button>
                      ` : ''}
                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        ` : ''}

        <!-- 4. TAB: GD TOPICS & SCRIPTS (ONLY IN GD+SRT) -->
        ${activeFolder === 'topics' ? `
          <div class="folder-view-pane">
            <div class="folder-breadcrumb">
              <span>📁 Classroom_Vault</span>
              <span>›</span>
              <span>${batch.title.replace(/\s+/g, '_')}</span>
              <span>›</span>
              <span style="color:#0284c7; font-weight:700;">🗣️ Top_GD_Topics_and_Scripts/</span>
              <span class="crumb-count">${topics.length} Defence Topics</span>
            </div>

            <div style="display:flex; flex-direction:column; gap:0.85rem;">
              ${topics.map(g => `
                <div style="background:#ffffff; border:1.5px solid #e2e8f0; border-radius:10px; padding:1.15rem; box-shadow:0 2px 6px rgba(0,0,0,0.03);">
                  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
                    <span style="font-size:0.72rem; font-weight:800; color:#0284c7; background:#e0f2fe; padding:0.15rem 0.45rem; border-radius:4px; text-transform:uppercase;">
                      ${g.category || 'Defence Policy'}
                    </span>
                  </div>
                  <h4 style="color:#0f172a; margin:0 0 0.45rem; font-size:1.05rem;">${g.title}</h4>
                  <p style="font-size:0.86rem; color:#475569; margin-bottom:0.5rem; background:#f8fafc; padding:0.6rem; border-left:3px solid #0284c7; border-radius:4px;">
                    <strong>Opening Speech Script:</strong> "${g.introduction}"
                  </p>
                  <div style="font-size:0.82rem; color:#1e293b; margin-bottom:0.5rem;">
                    <strong style="color:#16a34a;">Key Arguments FOR:</strong>
                    <ul style="margin-left:1.25rem; margin-top:0.25rem;">
                      ${(g.pros || []).map(p => `<li>${p}</li>`).join('')}
                    </ul>
                  </div>
                  ${g.conclusion ? `
                    <p style="font-size:0.82rem; color:#334155; margin:0;">
                      <strong style="color:#0284c7;">Balanced Conclusion:</strong> ${g.conclusion}
                    </p>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- 5. TAB: QUICK SRT SIMULATOR -->
        ${activeFolder === 'srt-engine' ? `
          <div class="folder-view-pane" style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:1.5rem; text-align:center;">
            <div style="max-width:620px; margin:0 auto;">
              <span style="font-size:2.5rem; display:block; margin-bottom:0.5rem;">🎯</span>
              <h3 style="font-size:1.35rem; color:#0a192f; margin-bottom:0.5rem;">Airforce SRT Interactive Practice Engine</h3>
              <p style="color:#475569; font-size:0.9rem; line-height:1.5; margin-bottom:1.25rem;">
                Simulate the real IAF Airmen selection test under strict 30-minute exam pressure. Solve 45 military & everyday emergency situations with instant Psychological Profiling and OLQ Assessment.
              </p>
              <div style="display:flex; justify-content:center; gap:1.5rem; margin-bottom:1.5rem; flex-wrap:wrap;">
                <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem 1.25rem;">
                  <strong style="color:#0284c7; font-size:1.2rem; display:block;">45</strong>
                  <span style="font-size:0.75rem; color:#64748b;">Total Situations</span>
                </div>
                <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem 1.25rem;">
                  <strong style="color:#ef4444; font-size:1.2rem; display:block;">30 Mins</strong>
                  <span style="font-size:0.75rem; color:#64748b;">Time Pressure</span>
                </div>
                <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem 1.25rem;">
                  <strong style="color:#10b981; font-size:1.2rem; display:block;">15 OLQs</strong>
                  <span style="font-size:0.75rem; color:#64748b;">Officer Rating</span>
                </div>
              </div>
              <button class="btn btn-primary" style="font-size:1rem; padding:0.75rem 2rem; font-weight:800; background:#0284c7; border:none; box-shadow:0 4px 14px rgba(2, 132, 199, 0.35);" onclick="App.launchSrtSimulator()">
                🚀 Launch Interactive SRT Simulator
              </button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  },

  // ==================== CBT MOCK TEST ENGINE (FULL PAGE) ====================
  launchCbtMockTest(testUrl, testTitle, batchId) {
    this.closeModal('generic-modal');
    this.quizPortalMode = 'cbt-mock';
    this.cbtMockState = {
      url: testUrl,
      title: testTitle || 'SKC Defence CBT Portal',
      batchId: batchId || this.state.activePhase2BatchId || 'phase2_1'
    };
    this.navigateTo('quiz-portal');
  },

  renderCbtMockView() {
    const container = document.getElementById('quiz-portal-container');
    if (!container || !this.cbtMockState) return;
    const bId = this.cbtMockState.batchId || 'phase2_1';

    container.innerHTML = `
      <div style="background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #cbd5e1; box-shadow:0 4px 16px rgba(0,0,0,0.08); margin-bottom:2rem;">
        <div style="display:flex; justify-content:space-between; align-items:center; background:#0b2a5b; color:#fff; padding:0.75rem 1.25rem; border-bottom:3px solid #ff9933; flex-wrap:wrap; gap:0.75rem;">
          <div style="display:flex; align-items:center; gap:0.75rem;">
            <button class="btn btn-outline" style="color:#fff; border-color:rgba(255,255,255,0.4); padding:0.4rem 0.85rem; font-size:0.82rem; font-weight:700;" onclick="App.openPhase2Viewer('${bId}', 'srt-mocks')">
              ← Back to Classroom
            </button>
            <div>
              <strong style="font-size:1.05rem; display:block; color:#fff;">${this.cbtMockState.title}</strong>
              <span style="font-size:0.75rem; color:#cbd5e1;">Airforce Phase-II CBT Simulation Engine • 35 Scenarios / 30 Mins</span>
            </div>
          </div>
          <div style="display:flex; gap:0.5rem; align-items:center;">
            <span style="background:#138808; color:#fff; font-size:0.72rem; font-weight:800; padding:0.25rem 0.6rem; border-radius:4px;">🟢 CBT ACTIVE</span>
            <button class="btn btn-primary" style="padding:0.4rem 0.85rem; font-size:0.8rem; background:#10b981; color:#fff; font-weight:800; border:none;" onclick="App.downloadTestFile('${this.cbtMockState.url}', '${this.cbtMockState.title.replace(/'/g, "\\'")}')">
              ⬇ Download Test
            </button>
            <a href="${this.cbtMockState.url}" target="_blank" class="btn btn-primary" style="padding:0.4rem 0.85rem; font-size:0.8rem; background:#ff9933; color:#1e293b; text-decoration:none; font-weight:800; border:none;">
              ⛶ Open Dedicated Tab
            </a>
          </div>
        </div>
        <div style="width:100%; height:calc(100vh - 170px); min-height:620px; background:#f8fafc;">
          <iframe src="${this.cbtMockState.url}" style="width:100%; height:100%; border:none; display:block;" title="${this.cbtMockState.title}"></iframe>
        </div>
      </div>
    `;
  },

  // ==================== INTERACTIVE CLASS QUIZ ENGINE ====================
  quizPortalMode: 'class-quiz',
  cbtMockState: null,
  quizState: {
    batchId: null,
    classNo: null,
    quiz: null,
    currentQ: 0,
    answers: {},
    timeRemaining: 900,
    intervalId: null,
    lang: 'bilingual',
    submitted: false
  },

  launchClassQuiz(batchId, classNo) {
    this.closeModal('generic-modal');
    const batch = (this.state.phase2Batches || []).find(b => b.id === batchId) || (this.state.phase2Batches || [])[0];
    if (!batch) return;
    const classItem = (batch.srtClassPdfs || []).find(p => p.classNo === classNo);
    if (!classItem || !classItem.quiz) {
      alert('Quiz not found for this class.');
      return;
    }

    if (this.quizState.intervalId) clearInterval(this.quizState.intervalId);

    const quiz = classItem.quiz;
    this.quizState = {
      batchId: batchId,
      classNo: classNo,
      classItem: classItem,
      quiz: quiz,
      currentQ: 0,
      answers: {},
      timeRemaining: (quiz.durationMinutes || 15) * 60,
      intervalId: null,
      lang: 'bilingual',
      submitted: false
    };

    this.quizPortalMode = 'class-quiz';

    // Start timer
    this.quizState.intervalId = setInterval(() => {
      if (this.quizState.timeRemaining > 0) {
        this.quizState.timeRemaining--;
        this.updateQuizTimerDisplay();
      } else {
        clearInterval(this.quizState.intervalId);
        this.finishClassQuiz(true);
      }
    }, 1000);

    this.navigateTo('quiz-portal');
  },

  renderQuizPortal() {
    if (this.quizPortalMode === 'cbt-mock') {
      this.renderCbtMockView();
    } else {
      if (this.quizState && this.quizState.submitted) {
        this.renderQuizScorecardView();
      } else if (this.quizState && this.quizState.quiz) {
        this.renderClassQuizView();
      } else {
        this.navigateTo('phase2', { replace: true });
      }
    }
  },

  updateQuizTimerDisplay() {
    const el = document.getElementById('class-quiz-timer');
    if (!el) return;
    const m = Math.floor(this.quizState.timeRemaining / 60);
    const s = this.quizState.timeRemaining % 60;
    el.textContent = `⏱️ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    if (this.quizState.timeRemaining < 120) {
      el.classList.add('urgent');
    } else {
      el.classList.remove('urgent');
    }
  },

  renderClassQuizView() {
    const container = document.getElementById('quiz-portal-container');
    if (!container) return;
    const qState = this.quizState;
    if (!qState || !qState.quiz) return;
    const quiz = qState.quiz;
    const questions = quiz.questions || [];
    const q = questions[qState.currentQ];
    if (!q) return;

    const m = Math.floor(qState.timeRemaining / 60);
    const s = qState.timeRemaining % 60;
    const isUrgent = qState.timeRemaining < 120;
    const selectedOpt = qState.answers[qState.currentQ];

    container.innerHTML = `
      <div class="quiz-container" style="border:1.5px solid #cbd5e1; box-shadow:0 4px 16px rgba(0,0,0,0.06); margin-bottom:2rem;">
        <!-- Header Bar -->
        <div class="quiz-header-bar">
          <div style="display:flex; align-items:center; gap:0.75rem;">
            <button type="button" class="btn btn-outline" style="color:#fff; border-color:rgba(255,255,255,0.4); padding:0.35rem 0.75rem; font-size:0.8rem; font-weight:700;" onclick="App.exitQuizConfirm()">
              ← Exit Test
            </button>
            <div>
              <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.15rem;">
                <span style="background:#ff9933; color:#0b2a5b; font-weight:800; font-size:0.75rem; padding:0.2rem 0.55rem; border-radius:4px; text-transform:uppercase;">
                  🎯 CLASS ${String(qState.classNo).padStart(2, '0')} QUIZ
                </span>
                <span style="background:rgba(255,255,255,0.18); color:#fff; font-size:0.75rem; font-weight:700; padding:0.2rem 0.5rem; border-radius:4px;">
                  Scenario ${qState.currentQ + 1} of ${questions.length}
                </span>
              </div>
              <strong style="font-size:0.95rem; color:#fff; display:block;">${quiz.title}</strong>
            </div>
          </div>

          <div style="display:flex; align-items:center; gap:0.6rem; flex-wrap:wrap;">
            <!-- Language Switcher -->
            <div class="quiz-lang-selector">
              <button class="quiz-lang-btn ${qState.lang === 'bilingual' ? 'active' : ''}" onclick="App.setQuizLang('bilingual')">Both (द्विभाषी)</button>
              <button class="quiz-lang-btn ${qState.lang === 'en' ? 'active' : ''}" onclick="App.setQuizLang('en')">English</button>
              <button class="quiz-lang-btn ${qState.lang === 'hi' ? 'active' : ''}" onclick="App.setQuizLang('hi')">हिंदी</button>
            </div>

            <!-- Timer Pill -->
            <div id="class-quiz-timer" class="quiz-timer-pill ${isUrgent ? 'urgent' : ''}">
              ⏱️ ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}
            </div>
          </div>
        </div>

        <!-- Question Palette Strip (1 to 15) -->
        <div class="quiz-palette-strip">
          ${questions.map((_, idx) => {
            const isAns = qState.answers[idx] !== undefined;
            const isCur = idx === qState.currentQ;
            let cls = 'quiz-q-num-btn';
            if (isCur) cls += ' active';
            else if (isAns) cls += ' answered';
            return `<button class="${cls}" onclick="App.jumpQuizQ(${idx})">${idx + 1}</button>`;
          }).join('')}
        </div>

        <!-- Question & Options Body -->
        <div class="quiz-card-body" style="padding:1.5rem 1.75rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.85rem; flex-wrap:gap; gap:0.5rem;">
            <span style="font-weight:800; color:#0284c7; font-size:0.9rem; letter-spacing:0.5px;">
              ⚡ SITUATION ${qState.currentQ + 1}
            </span>
            <span style="font-size:0.78rem; background:#e0f2fe; color:#0369a1; padding:0.25rem 0.6rem; border-radius:6px; font-weight:800;">
              OLQ Focus: ${q.olqAttribute || 'Crisis Reaction'}
            </span>
          </div>

          <!-- Situation Box -->
          <div class="quiz-situation-box" style="padding:1.25rem 1.5rem;">
            ${qState.lang !== 'hi' ? `
              <p style="font-size:1.1rem; font-weight:700; color:#0f172a; margin:0 0 0.6rem; line-height:1.5;">
                ${q.situationEn}
              </p>
            ` : ''}
            ${qState.lang !== 'en' ? `
              <p style="font-size:1.02rem; font-weight:600; color:#334155; margin:0; line-height:1.5;">
                ${q.situationHi}
              </p>
            ` : ''}
          </div>

          <!-- Options List -->
          <div class="quiz-options-list">
            ${q.options.map((opt, oIdx) => {
              const isSel = selectedOpt === oIdx;
              const letter = ['A', 'B', 'C', 'D'][oIdx];
              return `
                <div class="quiz-option-item ${isSel ? 'selected' : ''}" onclick="App.selectQuizOption(${oIdx})">
                  <div class="quiz-option-badge">${letter}</div>
                  <div style="flex:1;">
                    ${qState.lang !== 'hi' ? `
                      <div style="font-size:0.98rem; font-weight:600; color:#0f172a; margin-bottom:0.25rem; line-height:1.45;">
                        ${opt.textEn}
                      </div>
                    ` : ''}
                    ${qState.lang !== 'en' ? `
                      <div style="font-size:0.92rem; color:#475569; line-height:1.45;">
                        ${opt.textHi}
                      </div>
                    ` : ''}
                  </div>
                  ${isSel ? '<span style="color:#0284c7; font-weight:800; font-size:1.3rem;">✔</span>' : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- Bottom Actions Footer -->
        <div class="quiz-actions-footer">
          <div style="display:flex; gap:0.5rem;">
            <button class="btn btn-outline" style="padding:0.55rem 1.15rem; font-size:0.85rem;" ${qState.currentQ === 0 ? 'disabled' : ''} onclick="App.prevQuizQ()">
              ⬅ Previous
            </button>
            <button class="btn btn-secondary" style="padding:0.55rem 0.95rem; font-size:0.82rem; background:#f1f5f9; color:#475569;" onclick="App.clearQuizAnswer()">
              🧹 Clear Choice
            </button>
          </div>

          <div style="display:flex; gap:0.5rem; align-items:center;">
            ${qState.currentQ < questions.length - 1 ? `
              <button class="btn btn-primary" style="padding:0.55rem 1.4rem; font-size:0.9rem; font-weight:800;" onclick="App.nextQuizQ()">
                Next ➡
              </button>
            ` : `
              <button class="btn btn-primary" style="padding:0.6rem 1.5rem; font-size:0.92rem; font-weight:800; background:#10b981; border:none; box-shadow:0 2px 10px rgba(16,185,129,0.35);" onclick="App.finishClassQuiz()">
                🏁 Submit Quiz
              </button>
            `}
          </div>
        </div>
      </div>
    `;
  },

  setQuizLang(lang) {
    this.quizState.lang = lang;
    this.renderClassQuizView();
  },

  selectQuizOption(optIdx) {
    this.quizState.answers[this.quizState.currentQ] = optIdx;
    this.renderClassQuizView();
  },

  clearQuizAnswer() {
    delete this.quizState.answers[this.quizState.currentQ];
    this.renderClassQuizView();
  },

  jumpQuizQ(qIdx) {
    this.quizState.currentQ = qIdx;
    this.renderClassQuizView();
  },

  prevQuizQ() {
    if (this.quizState.currentQ > 0) {
      this.quizState.currentQ--;
      this.renderClassQuizView();
    }
  },

  nextQuizQ() {
    if (this.quizState.currentQ < this.quizState.quiz.questions.length - 1) {
      this.quizState.currentQ++;
      this.renderClassQuizView();
    }
  },

  exitQuizConfirm() {
    if (confirm('Are you sure you want to exit this quiz? Your current progress will be lost.')) {
      if (this.quizState.intervalId) clearInterval(this.quizState.intervalId);
      this.openPhase2Viewer(this.quizState.batchId, 'srt-pdfs');
    }
  },

  finishClassQuiz(autoSubmitted = false) {
    if (!autoSubmitted) {
      const answered = Object.keys(this.quizState.answers).length;
      const total = this.quizState.quiz.questions.length;
      if (answered < total) {
        if (!confirm(`You have answered ${answered} out of ${total} situations. Are you sure you want to submit?`)) {
          return;
        }
      }
    }

    if (this.quizState.intervalId) clearInterval(this.quizState.intervalId);
    this.quizState.submitted = true;
    this.renderQuizScorecardView();
  },

  renderQuizScorecardView() {
    const container = document.getElementById('quiz-portal-container');
    if (!container || !this.quizState || !this.quizState.quiz) return;

    // Calculate score
    const questions = this.quizState.quiz.questions;
    let correct = 0;
    let wrong = 0;
    questions.forEach((q, idx) => {
      const userAns = this.quizState.answers[idx];
      if (userAns !== undefined) {
        if (userAns === q.correct) correct++;
        else wrong++;
      }
    });

    const attempted = correct + wrong;
    const skipped = questions.length - attempted;
    const scorePercent = Math.round((correct / questions.length) * 100);

    let olqRating = '⭐⭐⭐⭐ Good OLQ Fit (Recommended)';
    let badgeColor = '#10b981';
    let assessmentMsg = 'Your decisions reflect strong officer-like qualities, effective intelligence, and prompt crisis reaction.';

    if (scorePercent >= 85) {
      olqRating = '⭐⭐⭐⭐⭐ Outstanding (Cleared - Top 5% Merit)';
      badgeColor = '#059669';
      assessmentMsg = 'Exceptional leadership, speed of decision, and moral courage. Ready for Airforce Phase-II!';
    } else if (scorePercent >= 50) {
      olqRating = '⭐⭐⭐ Average (Needs Speed & Practical Sense)';
      badgeColor = '#f59e0b';
      assessmentMsg = 'Good logical reactions, but focus on taking more decisive initiative without hesitation.';
    } else {
      olqRating = '⚠️ Needs Improvement in Psychological Readiness';
      badgeColor = '#ef4444';
      assessmentMsg = 'Review the psychologist\'s explanations below and practice positive reaction formulation.';
    }

    container.innerHTML = `
      <div style="background:#ffffff; border-radius:12px; overflow:hidden; border:1.5px solid #cbd5e1; box-shadow:0 4px 16px rgba(0,0,0,0.06); margin-bottom:2rem;">
        <!-- Hero Score Banner -->
        <div style="background:linear-gradient(135deg, #0b2a5b 0%, #1e3a8a 100%); color:#fff; padding:2rem 1.5rem; text-align:center; border-bottom:4px solid #ff9933;">
          <span style="background:${badgeColor}; color:#fff; font-weight:800; font-size:0.82rem; padding:0.3rem 0.85rem; border-radius:20px; text-transform:uppercase; display:inline-block; margin-bottom:0.75rem;">
            ${olqRating}
          </span>
          <h2 style="font-size:1.8rem; margin:0 0 0.5rem; color:#fff;">Psychological Response Scorecard</h2>
          <div style="font-size:3.5rem; font-weight:900; color:#ff9933; margin:0.35rem 0; line-height:1;">
            ${scorePercent}%
          </div>
          <p style="font-size:1.05rem; color:#cbd5e1; margin:0 auto; max-width:550px;">
            ${assessmentMsg}
          </p>
        </div>

        <!-- Metrics Grid -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(120px, 1fr)); gap:0.75rem; padding:1.25rem 1.5rem; background:#f8fafc; border-bottom:1px solid #e2e8f0;">
          <div style="background:#fff; border:1px solid #cbd5e1; border-radius:8px; padding:0.75rem; text-align:center;">
            <strong style="color:#0f172a; font-size:1.4rem; display:block;">${questions.length}</strong>
            <span style="font-size:0.75rem; color:#64748b;">Total Scenarios</span>
          </div>
          <div style="background:#fff; border:1px solid #cbd5e1; border-radius:8px; padding:0.75rem; text-align:center;">
            <strong style="color:#0284c7; font-size:1.4rem; display:block;">${attempted}</strong>
            <span style="font-size:0.75rem; color:#64748b;">Attempted</span>
          </div>
          <div style="background:#fff; border:1px solid #cbd5e1; border-radius:8px; padding:0.75rem; text-align:center;">
            <strong style="color:#10b981; font-size:1.4rem; display:block;">${correct}</strong>
            <span style="font-size:0.75rem; color:#64748b;">Optimal OLQ (✔)</span>
          </div>
          <div style="background:#fff; border:1px solid #cbd5e1; border-radius:8px; padding:0.75rem; text-align:center;">
            <strong style="color:#ef4444; font-size:1.4rem; display:block;">${wrong}</strong>
            <span style="font-size:0.75rem; color:#64748b;">Sub-Optimal (✘)</span>
          </div>
          <div style="background:#fff; border:1px solid #cbd5e1; border-radius:8px; padding:0.75rem; text-align:center;">
            <strong style="color:#64748b; font-size:1.4rem; display:block;">${skipped}</strong>
            <span style="font-size:0.75rem; color:#64748b;">Skipped</span>
          </div>
        </div>

        <!-- Action Row -->
        <div style="padding:1.25rem 1.5rem; display:flex; gap:0.75rem; flex-wrap:wrap; justify-content:center; background:#fff; border-bottom:1px solid #e2e8f0;">
          <button class="btn btn-primary" style="padding:0.65rem 1.4rem; font-weight:800; background:#0284c7;" onclick="App.toggleQuizReview()">
            📖 View Detailed Solutions & Explanations
          </button>
          <button class="btn btn-outline" style="padding:0.65rem 1.25rem; font-weight:700;" onclick="App.launchClassQuiz('${this.quizState.batchId}', ${this.quizState.classNo})">
            🔄 Retake Quiz
          </button>
          <button class="btn btn-defence" style="padding:0.65rem 1.25rem; font-weight:700;" onclick="App.downloadWatermarkedPdf('${this.quizState.classItem.url}')">
            📥 Download Class Notes PDF
          </button>
          <button class="btn btn-secondary" style="padding:0.65rem 1.25rem; font-weight:700; background:#f1f5f9;" onclick="App.openPhase2Viewer('${this.quizState.batchId}', 'srt-pdfs')">
            🔙 Back to Classroom
          </button>
        </div>

        <!-- Detailed Solutions Review (Collapsible) -->
        <div id="quiz-review-container" style="display:none; padding:1.5rem; background:#f8fafc;">
          <h4 style="color:#0f172a; margin:0 0 1rem; font-size:1.15rem; border-bottom:2px solid #0284c7; padding-bottom:0.4rem;">
            Psychological Breakdown of All 15 Situations
          </h4>
          <div style="display:flex; flex-direction:column; gap:1.15rem;">
            ${questions.map((q, idx) => {
              const userAns = this.quizState.answers[idx];
              const isCorrect = userAns === q.correct;
              const isSkipped = userAns === undefined;
              const statusCls = isCorrect ? 'color:#10b981;' : (isSkipped ? 'color:#64748b;' : 'color:#ef4444;');
              const statusBadge = isCorrect ? '✔ Optimal Response' : (isSkipped ? '⚠️ Skipped' : '✘ Sub-Optimal Decision');

              return `
                <div style="background:#ffffff; border:1px solid #cbd5e1; border-radius:10px; padding:1.15rem;">
                  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem; flex-wrap:wrap; gap:0.4rem;">
                    <span style="font-weight:800; font-size:0.88rem; color:#0f172a;">Scenario ${idx + 1}</span>
                    <span style="font-weight:800; font-size:0.8rem; ${statusCls}">${statusBadge}</span>
                  </div>
                  <p style="font-size:1rem; font-weight:700; color:#1e293b; margin:0 0 0.35rem; line-height:1.45;">${q.situationEn}</p>
                  <p style="font-size:0.92rem; color:#475569; margin:0 0 0.85rem; line-height:1.45;">${q.situationHi}</p>
                  
                  <div style="display:flex; flex-direction:column; gap:0.45rem; margin-bottom:0.85rem;">
                    ${q.options.map((opt, oIdx) => {
                      const isOptCorrect = oIdx === q.correct;
                      const isUserChoice = oIdx === userAns;
                      let bg = '#f8fafc';
                      let bd = '#e2e8f0';
                      if (isOptCorrect) { bg = '#dcfce7'; bd = '#86efac'; }
                      else if (isUserChoice && !isOptCorrect) { bg = '#fee2e2'; bd = '#fca5a5'; }

                      return `
                        <div style="padding:0.6rem 0.85rem; background:${bg}; border:1.5px solid ${bd}; border-radius:6px; font-size:0.88rem;">
                          <strong>${['A','B','C','D'][oIdx]}.</strong> ${opt.textEn}
                          <div style="font-size:0.82rem; color:#64748b; margin-top:0.15rem;">${opt.textHi}</div>
                          ${isOptCorrect ? '<span style="color:#15803d; font-weight:800; font-size:0.8rem; margin-top:0.25rem; display:block;">(✔ Recommended Psychological Choice)</span>' : ''}
                          ${isUserChoice && !isOptCorrect ? '<span style="color:#dc2626; font-weight:800; font-size:0.8rem; margin-top:0.25rem; display:block;">(Your Choice)</span>' : ''}
                        </div>
                      `;
                    }).join('')}
                  </div>

                  <div style="background:#eff6ff; border-left:3px solid #0284c7; padding:0.75rem 1rem; border-radius:4px; font-size:0.85rem; color:#1e3a8a;">
                    <strong>🧠 Psychologist's Assessment (${q.olqAttribute}):</strong>
                    <div style="margin-top:0.2rem;">${q.explanationEn}</div>
                    <div style="color:#3b82f6; margin-top:0.25rem;">${q.explanationHi}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
  },

  toggleQuizReview() {
    const el = document.getElementById('quiz-review-container');
    if (el) {
      el.style.display = el.style.display === 'none' ? 'block' : 'none';
      if (el.style.display === 'block') {
        el.scrollIntoView({ behavior: 'smooth' });
      }
    }
  },

  filterCards(query, containerId) {
    const q = (query || '').toLowerCase().trim();
    const container = document.getElementById(containerId);
    if (!container) return;
    const cards = container.children;
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const title = card.getAttribute('data-title') || card.textContent.toLowerCase();
      if (!q || title.includes(q)) {
        card.style.display = '';
      } else {
        card.style.display = 'none';
      }
    }
  },

  toggleBatchUpload(type) {
    if (type === 'video') {
      const p = document.getElementById('batch-yt-upload-panel');
      if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
    } else if (type === 'pdf') {
      const p = document.getElementById('batch-pdf-upload-panel');
      if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
    }
  },

  async handleBatchUploadVideo(event, batchId) {
    event.preventDefault();
    const btn = document.getElementById('btn-submit-batch-video');
    const title = document.getElementById('batch-yt-title').value.trim();
    const topic = document.getElementById('batch-yt-topic').value.trim();
    const youtubeUrl = document.getElementById('batch-yt-url').value.trim();
    const notes = document.getElementById('batch-yt-notes').value.trim();

    if (!title || !youtubeUrl) return alert('Please enter video title and YouTube URL.');

    try {
      if (btn) { btn.disabled = true; btn.innerText = '⏳ Saving Permanently...'; }

      const res = await fetch(`/api/phase2/${batchId}/videos`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: JSON.stringify({ title, topic, youtubeUrl, notes })
      });
      const data = await res.json();

      if (data.success) {
        alert('✅ Video class added permanently to YouTube folder! All users can now view it.');
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        this.openPhase2Viewer(batchId, 'youtube');
        this.renderPhase2();
      } else {
        alert('Failed: ' + (data.message || 'Error adding video'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Save Video to Folder (Permanent)'; }
    }
  },

  async handleBatchUploadPdf(event, batchId) {
    event.preventDefault();
    const btn = document.getElementById('btn-submit-batch-pdf');
    const title = document.getElementById('batch-pdf-title').value.trim();
    const topic = document.getElementById('batch-pdf-topic').value.trim();
    const fileInput = document.getElementById('batch-pdf-file');

    if (!title) return alert('Please enter PDF document title.');

    try {
      if (btn) { btn.disabled = true; btn.innerText = '⏳ Uploading & Saving...'; }

      const formData = new FormData();
      formData.append('title', title);
      formData.append('topic', topic || 'Phase-II Notes');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        formData.append('pdfFile', fileInput.files[0]);
      } else {
        formData.append('existingPdfUrl', '/uploads/pdfs/phase2_gd_guide.pdf');
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/phase2/${batchId}/pdfs`, {
        method: 'POST',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: formData
      });
      const data = await res.json();

      if (data.success) {
        alert('✅ PDF study material uploaded permanently to PDF folder! All users can now view it.');
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        this.openPhase2Viewer(batchId, 'pdf');
        this.renderPhase2();
      } else {
        alert('Failed: ' + (data.message || 'Error uploading PDF'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Save PDF to Folder (Permanent)'; }
    }
  },

  async deleteBatchVideo(batchId, videoId) {
    if (!confirm('Are you sure you want to delete this YouTube video from the folder? It will be permanently removed for all users.')) return;
    try {
      const res = await fetch(`/api/phase2/${batchId}/videos/${videoId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        }
      });
      const data = await res.json();
      if (data.success) {
        alert('Video removed successfully.');
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        this.openPhase2Viewer(batchId, 'youtube');
        this.renderPhase2();
      } else {
        alert('Failed: ' + (data.message || 'Could not delete video'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  },

  async deleteBatchPdf(batchId, pdfId) {
    if (!confirm('Are you sure you want to delete this PDF file from the folder? It will be permanently removed for all users.')) return;
    try {
      const res = await fetch(`/api/phase2/${batchId}/pdfs/${pdfId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        }
      });
      const data = await res.json();
      if (data.success) {
        alert('PDF removed successfully.');
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        this.openPhase2Viewer(batchId, 'pdf');
        this.renderPhase2();
      } else {
        alert('Failed: ' + (data.message || 'Could not delete PDF'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  },

  launchSrtSimulator() {
    this.closeModal('generic-modal');
    this.navigateTo('srt-viewport');
    window.srtEngineInstance = new SRTEngine(this.state.srtScenarios, (result) => {
      App.showSrtResult(result);
    });
    window.srtEngineInstance.start();
  },

  showSrtResult(result) {
    const container = document.getElementById('srt-viewport');
    if (!container) return;

    container.innerHTML = `
      <div class="analytics-card">
        <div class="score-hero-banner" style="background:linear-gradient(135deg, #1e293b 0%, #0f172a 100%); border:2px solid #ca8a04;">
          <span style="color:#facc15; font-weight:800; text-transform:uppercase; font-size:0.85rem;">
            Psychological Response Report
          </span>
          <h2 style="font-size:1.8rem; margin:0.35rem 0 1rem; color:#fff;">Airforce Situation Reaction Test (SRT) Result</h2>
          <div class="score-big-circle" style="border-color:#facc15;">
            <strong style="color:#facc15;">${result.olqScore}%</strong>
            <span>OLQ Match</span>
          </div>
          <p style="color:#e2e8f0; font-size:1.05rem;">
            Psychological Recommendation: <strong style="color:#34d399;">${result.rating}</strong>
          </p>
        </div>

        <div class="analytics-kpi-grid">
          <div class="kpi-tile">
            <strong>${result.total}</strong>
            <span>Total Situations</span>
          </div>
          <div class="kpi-tile">
            <strong style="color:#0284c7;">${result.attempted}</strong>
            <span>Reacted In Time</span>
          </div>
          <div class="kpi-tile">
            <strong style="color:#10b981;">${result.bestCount}</strong>
            <span>Optimal Decision</span>
          </div>
        </div>

        <h3 style="font-size:1.25rem; color:#0a192f; margin-bottom:1rem; font-weight:800;">
          Situation-by-Situation Psychological Evaluation
        </h3>

        <div>
          ${result.scenarios.map((s, idx) => {
            const userPick = result.responses[s.id];
            const isBest = userPick === s.bestAnswer;
            return `
              <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:1.25rem; margin-bottom:1rem; border-left:5px solid ${isBest ? '#10b981' : '#f59e0b'};">
                <p style="font-weight:700; color:#0f172a; margin-bottom:0.5rem;">${s.situation}</p>
                <div style="font-size:0.9rem; margin-bottom:0.5rem;">
                  <strong>Your Selected Reaction:</strong> ${userPick !== undefined ? s.options[userPick] : '<span style="color:#ef4444;">No reaction in time</span>'}
                </div>
                <div style="font-size:0.85rem; color:#166534; background:#f0fdf4; padding:0.5rem 0.75rem; border-radius:6px; margin-bottom:0.4rem;">
                  <strong>Officer Like Qualities Assessed:</strong> ${s.olq}
                </div>
                <div style="font-size:0.85rem; color:#475569;">
                  <strong>Psychologist Insight:</strong> ${s.explanation}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div style="text-align:center; margin-top:2rem;">
          <button class="btn btn-primary" onclick="App.navigateTo('phase2')">
            ← Back to Phase-II Portal
          </button>
        </div>
      </div>
    `;
  },

  // 10. Current Affairs (Strictly Paid: No Login & No Payment = No Access)
  // "enko paid me rkho bina log in ir pese ke Koi bhi na dekh ske"
  selectCaSection(sec) {
    this.state.caActiveSection = sec || 'weekly';
    this.state.caSelectedMonth = null; // Reset drilldown when switching sections
    this.renderCurrentAffairs();
  },

  selectCaMonth(monthName) {
    if (!this.state.user) {
      alert('🔒 बिना लॉगिन के कोई भी मॉक टेस्ट या मैटेरियल नहीं देखा जा सकता। कृपया पहले अपने मोबाइल नंबर से लॉगिन करें।');
      this.openLoginModal();
      return;
    }
    const hasAccess = this.hasBatchAccess('ca_batch') || this.hasBatchAccess('ca_99') || (this.state.user && this.state.user.role === 'admin');
    if (!hasAccess) {
      alert(`🔒 ${monthName} के Weekly Mocks केवल Current Affairs पेड बैच (₹99) के छात्रों के लिए हैं।\n\nबिना फीस (₹99) पेमेंट किए कोई भी मॉक टेस्ट या पीडीएफ नहीं देखा जा सकता।\n\nकृपया अभी बैच एनरोल करें।`);
      this.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', 99);
      return;
    }
    this.state.caSelectedMonth = monthName;
    this.renderCurrentAffairs();
    const area = document.getElementById('ca-content-area');
    if (area) area.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  backToCaMonths() {
    this.state.caSelectedMonth = null;
    this.renderCurrentAffairs();
  },

  startCaWeeklyMock(mockId) {
    if (!this.state.user) {
      alert('🔒 बिना लॉगिन के कोई भी मॉक टेस्ट नहीं दिया जा सकता। कृपया पहले लॉगिन करें।');
      this.openLoginModal();
      return;
    }
    const hasAccess = this.hasBatchAccess('ca_batch') || this.hasBatchAccess('ca_99') || (this.state.user && this.state.user.role === 'admin');
    if (!hasAccess) {
      alert('🔒 यह टेस्ट केवल Current Affairs पेड बैच (₹99) के छात्रों के लिए है। बिना फीस जमा किए इसे नहीं दिया जा सकता।\n\nकृपया अभी बैच एनरोल करें।');
      this.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', 99);
      return;
    }

    const ca = this.state.currentAffairs || { weekly: [], monthly: [] };
    const mock = (ca.weekly || []).find(w => w.id === mockId);
    if (!mock) return alert('Mock test not found');

    // Build or use CBT questions
    const questions = (mock.mockQuestions && mock.mockQuestions.length > 0)
      ? mock.mockQuestions
      : this.generateCaMockQuestions(mock);

    const testDuration = mock.durationMins || (questions && questions.length > 0 ? questions.length : 10);
    const testObj = {
      id: mock.id,
      title: mock.title || `${mock.month} ${mock.week} CBT Mock Test`,
      category: 'Current Affairs',
      duration: testDuration,
      durationMinutes: testDuration,
      totalMarks: questions.length,
      maxMarks: questions.length,
      positiveMarks: 1,
      negativeMarks: 0.25,
      instructions: 'Authentic Current Affairs CBT Mock Test. +1 Mark for Correct Answer, -0.25 Negative Marking. Timer starts upon test initialization.',
      questions: questions
    };

    this.navigateTo('test-viewport');
    window.cbtEngineInstance = new CBTTestEngine(testObj, (result) => {
      App.showScorecard(result);
    });
    window.cbtEngineInstance.start();
  },

  startCaMonthlyMock(monthName) {
    if (!this.state.user) {
      alert('🔒 बिना लॉगिन के कोई भी मॉक टेस्ट नहीं दिया जा सकता। कृपया पहले लॉगिन करें।');
      this.openLoginModal();
      return;
    }
    const hasAccess = this.hasBatchAccess('ca_batch') || this.hasBatchAccess('ca_99') || (this.state.user && this.state.user.role === 'admin');
    if (!hasAccess) {
      alert('🔒 यह टेस्ट केवल Current Affairs पेड बैच (₹99) के छात्रों के लिए है। बिना फीस जमा किए इसे नहीं दिया जा सकता।\n\nकृपया अभी बैच एनरोल करें।');
      this.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', 99);
      return;
    }

    const ca = this.state.currentAffairs || { weekly: [], monthly: [] };
    const monthWeeks = (ca.weekly || []).filter(w => (w.month || '').trim().toLowerCase() === (monthName || '').trim().toLowerCase());
    const compiledQuestions = monthWeeks.flatMap(w => w.mockQuestions || []);
    if (compiledQuestions.length === 0) {
      return alert('Monthly Mega Mock questions are being updated for ' + monthName);
    }

    const testDuration = compiledQuestions.length;
    const testObj = {
      id: 'ca_monthly_mock_' + monthName.toLowerCase().replace(/\s+/g, '_'),
      title: `${monthName} Complete Monthly Revision Mega Mock`,
      category: 'Current Affairs Monthly',
      duration: testDuration,
      durationMinutes: testDuration,
      totalMarks: compiledQuestions.length,
      maxMarks: compiledQuestions.length,
      positiveMarks: 1,
      negativeMarks: 0.25,
      instructions: `Compiled ${monthName} Mega CBT Mock Test (${compiledQuestions.length} Questions from all Weekly Sessions). +1 Correct, -0.25 Wrong.`,
      questions: compiledQuestions
    };

    this.navigateTo('test-viewport');
    window.cbtEngineInstance = new CBTTestEngine(testObj, (result) => {
      App.showScorecard(result);
    });
    window.cbtEngineInstance.start();
  },

  generateCaMockQuestions(mock) {
    const samplePool = [
      {
        question: "DRDO recently conducted successful flight trials of which indigenously developed short-range air defence missile system?",
        options: ["Very Short Range Air Defence System (VSHORADS)", "Akash-NG Surface-to-Air Missile", "Quick Reaction SAM (QRSAM)", "Medium Range SAM (MRSAM)"],
        answer: 0,
        explanation: "DRDO successfully flight-tested the VSHORADS missile system with state-of-the-art miniaturized reaction control and dual-thrust solid motor propulsion."
      },
      {
        question: "Which multilateral naval maritime exercise was recently conducted by the Indian Navy with Quad partner nations?",
        options: ["Exercise MALABAR", "Exercise VARUNA", "Exercise SIMBEX", "Exercise MILAN"],
        answer: 0,
        explanation: "Exercise MALABAR is a high-tempo multilateral maritime exercise featuring the navies of India, the United States, Japan, and Australia."
      },
      {
        question: "Who among the following chairs the Defence Acquisition Council (DAC), the highest decision-making body for defence capital procurements?",
        options: ["Chief of Defence Staff (CDS)", "Union Defence Minister", "Prime Minister of India", "National Security Advisor (NSA)"],
        answer: 1,
        explanation: "The Defence Acquisition Council (DAC) is chaired by the Union Defence Minister of India."
      },
      {
        question: "What is the code name of the biennial pan-India coastal defence exercise conducted by the Indian Navy and Coast Guard?",
        options: ["Operation Sagar Bandhu", "Exercise Sea Vigil", "Exercise Sagar Kavach", "Exercise Paschim Lehar"],
        answer: 1,
        explanation: "Exercise 'Sea Vigil' evaluates maritime coastal defence readiness across all 7,516 km of the Indian coastline and Exclusive Economic Zone (EEZ)."
      },
      {
        question: "Which Indian Naval Ship was commissioned as the second nuclear-powered ballistic missile submarine (SSBN) of the Arihant class?",
        options: ["INS Arighat (S3)", "INS Chakra (S71)", "INS Khanderi (S22)", "INS Vagir (S25)"],
        answer: 0,
        explanation: "INS Arighat (S3) is India's second indigenously built Arihant-class nuclear ballistic missile submarine strengthening the nuclear triad."
      },
      {
        question: "Which north-eastern state houses the strategically vital Sela and Nechiphu tunnels constructed by the Border Roads Organisation (BRO)?",
        options: ["Sikkim", "Arunachal Pradesh", "Ladakh", "Uttarakhand"],
        answer: 1,
        explanation: "The Sela and Nechiphu tunnels provide all-weather, high-altitude strategic connectivity to Tawang in Arunachal Pradesh."
      },
      {
        question: "Who is the current Chief of the Air Staff (CAS) of the Indian Air Force?",
        options: ["Air Chief Marshal Amar Preet Singh", "Air Chief Marshal V.R. Chaudhari", "Air Chief Marshal Rakesh Bhadauria", "Air Chief Marshal Birender Dhanoa"],
        answer: 0,
        explanation: "Air Chief Marshal Amar Preet Singh took charge as the 28th Chief of the Air Staff of the Indian Air Force."
      },
      {
        question: "The 25-tonne 'Zorawar' combat light tank indigenously designed by DRDO & L&T is optimized primarily for operations in which terrain?",
        options: ["High-altitude mountain warfare along LAC (Ladakh & Sikkim)", "Island amphibious combat", "Dense tropical rainforest warfare", "Exclusive urban tactical combat"],
        answer: 0,
        explanation: "Zorawar light tank is specifically engineered for high-altitude mountainous operations in Eastern Ladakh and Sikkim with exceptional mobility."
      },
      {
        question: "India signed landmark export contracts for Pinaka Multi-Barrel Rocket Launcher (MBRL) systems with which partner nation?",
        options: ["Armenia", "Vietnam", "Philippines", "Egypt"],
        answer: 0,
        explanation: "Armenia procured indigenously manufactured Pinaka MBRL systems and guided munitions from India in a landmark defence export deal."
      },
      {
        question: "Which variant of the Light Combat Aircraft (LCA) features the Uttam AESA Radar and advanced indigenous Electronic Warfare (EW) suite?",
        options: ["LCA Tejas Mk-1A", "LCA Navy Prototype 1", "AMCA Prototype", "TEDBF"],
        answer: 0,
        explanation: "LCA Tejas Mk-1A incorporates modern AESA radar, self-protection jammer pods, and improved maintenance turnaround capabilities."
      }
    ];

    return samplePool;
  },

  renderCurrentAffairs() {
    const bannerContainer = document.getElementById('ca-batch-banner');
    const tabsContainer = document.getElementById('ca-section-tabs');
    const crumbContainer = document.getElementById('ca-folder-breadcrumb');
    const contentArea = document.getElementById('ca-content-area');
    if (!contentArea) return;

    const ca = this.state.currentAffairs || { batchInfo: {}, months: [], weekly: [], monthly: [] };
    const batchInfo = ca.batchInfo || {
      id: 'ca_batch',
      title: 'Current Affairs Special Batch (Daily • Weekly • Monthly)',
      originalPrice: 199,
      offerPrice: 99,
      posterUrl: '/uploads/current_affairs_batch_poster.jpg',
      helpline: '+91 8058010219'
    };

    const weekly = ca.weekly || [];
    const monthly = ca.monthly || [];

    // Distinct list of months (January 2026 to November 2026)
    const defaultMonths = [
      { name: 'January 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'February 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'March 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'April 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'May 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'June 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'July 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'August 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'September 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'October 2026', badge: '📁 4 Weekly Mocks & PDFs', icon: '📅', count: 4 },
      { name: 'November 2026', badge: '📁 3 Weekly Mocks & PDFs', icon: '🔥', isCurrent: true, count: 3 }
    ];

    const months = (ca.months && ca.months.length > 0) ? ca.months : defaultMonths;

    const user = this.state.user;
    const hasBatch = this.hasBatchAccess('ca_batch') || this.hasBatchAccess('ca_99');
    const isAdmin = !!(user && user.role === 'admin');
    const activeSec = this.state.caActiveSection || 'weekly';
    const selectedMonth = this.state.caSelectedMonth;

    // 1. RENDER BATCH SHOWCASE / PAID OFFER BANNER
    if (bannerContainer) {
      bannerContainer.innerHTML = `
        <div class="ca-batch-hero-card" style="background:linear-gradient(135deg, #0a192f 0%, #0f172a 60%, #1e293b 100%); border:1.5px solid #0284c7; border-radius:16px; padding:1.25rem; color:#fff; box-shadow:0 8px 24px rgba(2,132,199,0.18); margin-bottom:1.25rem;">
          <div style="display:flex; flex-direction:row; flex-wrap:wrap; gap:1.25rem; align-items:center;">
            
            <!-- Poster Thumbnail -->
            <div style="flex:0 0 160px; max-width:180px; text-align:center;">
              <img src="/uploads/current_affairs_batch_poster.jpg" alt="Current Affairs Batch Poster - SKC Defence Academy" class="ca-poster-img" width="1280" height="1280" loading="lazy" decoding="async" onerror="this.onerror=null;this.style.display='none'" onclick="App.openMediaModal('/uploads/current_affairs_batch_poster.jpg', 'Current Affairs Batch Poster')">
              <span style="display:inline-block; margin-top:0.35rem; font-size:0.7rem; color:#94a3b8;">🔍 Click to enlarge</span>
            </div>

            <!-- Batch Details & Pricing -->
            <div style="flex:1; min-width:260px;">
              <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap; margin-bottom:0.4rem;">
                <span class="batch-badge" style="background:#0284c7; color:#fff; font-weight:800; font-size:0.72rem; padding:0.25rem 0.6rem;">
                  ⭐ NEW BATCH 2026-27
                </span>
                <span class="batch-badge" style="background:#f59e0b; color:#0f172a; font-weight:800; font-size:0.72rem; padding:0.25rem 0.6rem;">
                  🔥 DAILY • WEEKLY • MONTHLY
                </span>
                ${hasBatch ? `
                  <span class="batch-badge" style="background:#16a34a; color:#fff; font-weight:800; font-size:0.72rem; padding:0.25rem 0.6rem;">
                    ✓ BATCH ACTIVE & UNLOCKED
                  </span>
                ` : `
                  <span class="batch-badge" style="background:#fee2e2; color:#dc2626; font-weight:800; font-size:0.72rem; padding:0.25rem 0.6rem;">
                    🔒 100% PAID BATCH (लॉगिन और फीस अनिवार्य)
                  </span>
                `}
              </div>

              <h2 style="font-size:1.45rem; font-weight:900; color:#fff; margin:0 0 0.35rem 0; letter-spacing:0.5px;">
                ${batchInfo.title || 'Current Affairs Special Batch (Daily • Weekly • Monthly)'}
              </h2>
              <p style="margin:0 0 0.75rem 0; font-size:0.86rem; color:#cbd5e1; line-height:1.4;">
                Targeted Defence & National Current Affairs for <strong>Airforce Group X/Y, Navy SSR/MR, ICG, NDA & CDS</strong>.
              </p>

              <!-- Features Grid -->
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:0.35rem 0.75rem; margin-bottom:0.9rem; font-size:0.8rem; color:#e2e8f0;">
                <div><span style="color:#38bdf8;">✓</span> <strong>Daily</strong> Current Affairs Briefs</div>
                <div><span style="color:#38bdf8;">✓</span> <strong>Weekly</strong> High-Yield CBT Mocks</div>
                <div><span style="color:#38bdf8;">✓</span> <strong>Monthly</strong> Comprehensive Digests (70+ Pgs)</div>
                <div><span style="color:#38bdf8;">✓</span> <strong>Monthly</strong> Mega Revision Mock Tests with AIR</div>
              </div>

              <!-- Price & CTA Bar -->
              <div style="display:flex; align-items:center; gap:0.85rem; flex-wrap:wrap; border-top:1px dashed rgba(255,255,255,0.15); padding-top:0.75rem;">
                <div>
                  <span style="text-decoration:line-through; color:#94a3b8; font-size:0.9rem; margin-right:0.35rem;">Original: ₹${batchInfo.originalPrice || 199}/-</span>
                  <span style="font-size:1.5rem; font-weight:900; color:#4ade80;">Offer: ₹${batchInfo.offerPrice || 99}/-</span>
                  <span style="font-size:0.72rem; background:rgba(74,222,128,0.18); color:#4ade80; padding:0.15rem 0.45rem; border-radius:6px; margin-left:0.3rem; font-weight:700;">LIMITED TIME OFFER</span>
                </div>

                <div style="display:flex; gap:0.5rem; margin-left:auto; flex-wrap:wrap;">
                  ${hasBatch ? `
                    <div style="background:#15803d; color:#fff; font-weight:700; font-size:0.85rem; padding:0.5rem 1rem; border-radius:8px; display:flex; align-items:center; gap:0.35rem;">
                      <span>✓</span> All Weekly Mocks & Monthly Compendiums Unlocked!
                    </div>
                  ` : `
                    <button class="btn btn-primary" style="background:#16a34a; border-color:#16a34a; font-weight:800; font-size:0.92rem; padding:0.55rem 1.25rem; box-shadow:0 4px 12px rgba(22,163,74,0.35);" onclick="App.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', ${batchInfo.offerPrice || 99})">
                      ⚡ ENROLL NOW FOR ₹${batchInfo.offerPrice || 99}
                    </button>
                    ${!user ? `
                      <button class="btn btn-outline" style="color:#fff; border-color:rgba(255,255,255,0.4); font-size:0.82rem; padding:0.5rem 0.85rem;" onclick="App.openLoginModal()">
                        🔑 Student Login
                      </button>
                    ` : ''}
                    <a href="tel:${(batchInfo.helpline || '+918058010219').replace(/\s/g,'')}" class="btn btn-outline" style="color:#fff; border-color:rgba(255,255,255,0.3); font-size:0.82rem; padding:0.5rem 0.85rem; text-decoration:none;">
                      📞 Call: ${batchInfo.helpline || '+91 8058010219'}
                    </a>
                  `}
                </div>
              </div>

            </div>

          </div>
        </div>
      `;
    }

    // 2. RENDER TWO SECTION NAVIGATION TABS (पहला WEEKLY, दूसरा MONTHLY)
    if (tabsContainer) {
      tabsContainer.innerHTML = `
        <button class="folder-tab-btn ${activeSec === 'weekly' ? 'active' : ''}" onclick="App.selectCaSection('weekly')" style="${activeSec === 'weekly' ? 'background:#0284c7; color:#fff; font-weight:800;' : ''}">
          📅 पहला: WEEKLY CURRENT AFFAIRS <span class="folder-tab-badge" style="${activeSec === 'weekly' ? 'background:#fff; color:#0284c7;' : ''}">${weekly.length} Mocks</span>
        </button>
        <button class="folder-tab-btn ${activeSec === 'monthly' ? 'active' : ''}" onclick="App.selectCaSection('monthly')" style="${activeSec === 'monthly' ? 'background:#0284c7; color:#fff; font-weight:800;' : ''}">
          📖 दूसरा: MONTHLY CURRENT AFFAIRS <span class="folder-tab-badge" style="${activeSec === 'monthly' ? 'background:#fff; color:#0284c7;' : ''}">${monthly.length} Digests</span>
        </button>
      `;
    }

    // 3. STRICT GATING: IF USER IS NOT LOGGED IN -> NO ACCESS AT ALL!
    // "enko paid me rkho bina log in ir pese ke Koi bhi na dekh ske"
    if (!user) {
      if (crumbContainer) {
        crumbContainer.innerHTML = `
          <div class="folder-breadcrumb" style="margin:0.75rem 0 1.25rem;">
            <span class="crumb-root">📁 Current_Affairs_Vault</span>
            <span class="crumb-sep">›</span>
            <span style="color:#dc2626; font-weight:800;">🔒 LOGIN & FEE REQUIRED • लॉगिन और फीस अनिवार्य</span>
          </div>
        `;
      }

      contentArea.innerHTML = `
        <div style="max-width:680px; margin:2rem auto; background:#ffffff; border:2px solid #0284c7; border-radius:16px; padding:2.2rem 1.75rem; box-shadow:0 12px 30px rgba(0,0,0,0.08); text-align:center;">
          <div style="width:72px; height:72px; margin:0 auto 1.25rem; border-radius:50%; background:#eff6ff; display:flex; align-items:center; justify-content:center; font-size:2.4rem; border:2px solid #bfdbfe;">
            🔐
          </div>
          <span class="batch-badge" style="background:#fee2e2; color:#dc2626; font-weight:800; font-size:0.85rem; padding:0.35rem 0.9rem; border-radius:20px;">
            🔒 STRICT ACCESS GATE • लॉगिन और फीस अनिवार्य
          </span>
          <h3 style="font-size:1.45rem; color:#0a192f; margin:1rem 0 0.5rem; font-weight:900;">
            Current Affairs Paid Batch (Daily • Weekly • Monthly)
          </h3>
          <p style="color:#475569; font-size:0.95rem; line-height:1.6; max-width:540px; margin:0 auto 1.5rem;">
            यह कंटेंट केवल <strong>पेड बैच (₹99)</strong> के एनरोल्ड छात्रों के लिए सुरक्षित है। बिना लॉगिन किए और बिना फीस (₹99) पेमेंट किए कोई भी मॉक टेस्ट या पीडीएफ नहीं देखा जा सकता।
          </p>
          <div style="display:flex; justify-content:center; gap:0.75rem; flex-wrap:wrap;">
            <button class="btn btn-primary" style="padding:0.65rem 1.5rem; font-size:0.95rem; font-weight:800; background:#0284c7; border-color:#0284c7;" onclick="App.openLoginModal()">
              🔑 Login with Mobile Number (लॉगिन करें)
            </button>
            <button class="btn btn-primary" style="padding:0.65rem 1.5rem; font-size:0.95rem; font-weight:800; background:#16a34a; border-color:#16a34a;" onclick="App.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', ${batchInfo.offerPrice || 99})">
              ⚡ Enroll Now for ₹${batchInfo.offerPrice || 99} (फीस जमा करें)
            </button>
          </div>
          <div style="margin-top:1.25rem; font-size:0.82rem; color:#64748b;">
            📞 Helpline / WhatsApp Support: <strong>${batchInfo.helpline || '+91 8058010219'}</strong>
          </div>
        </div>
      `;
      return;
    }

    // 4. RENDER BREADCRUMB (FOR LOGGED IN USERS)
    if (crumbContainer) {
      if (activeSec === 'weekly') {
        if (!selectedMonth) {
          crumbContainer.innerHTML = `
            <div class="folder-breadcrumb" style="margin:0.75rem 0 1.25rem;">
              <span class="crumb-root">📁 Current_Affairs_Vault</span>
              <span class="crumb-sep">›</span>
              <span style="font-weight:700; color:#0284c7;">📅 WEEKLY_SECTION</span>
              <span class="crumb-sep">›</span>
              <span class="crumb-current">🗓️ Select a Month (Showing All Months)</span>
              <span class="crumb-count" style="margin-left:auto;">${months.length} Months Available</span>
            </div>
          `;
        } else {
          crumbContainer.innerHTML = `
            <div class="folder-breadcrumb" style="margin:0.75rem 0 1.25rem; display:flex; align-items:center; flex-wrap:wrap; gap:0.5rem;">
              <span class="crumb-root" style="cursor:pointer;" onclick="App.selectCaSection('weekly')">📁 Current_Affairs</span>
              <span class="crumb-sep">›</span>
              <span style="cursor:pointer; color:#0284c7; font-weight:700;" onclick="App.backToCaMonths()">📅 WEEKLY (All Months)</span>
              <span class="crumb-sep">›</span>
              <span class="crumb-current">🗓️ ${selectedMonth}/</span>
              <button class="btn btn-outline" style="margin-left:auto; padding:0.25rem 0.65rem; font-size:0.78rem; font-weight:700;" onclick="App.backToCaMonths()">
                ← Back to All Months
              </button>
            </div>
          `;
        }
      } else {
        crumbContainer.innerHTML = `
          <div class="folder-breadcrumb" style="margin:0.75rem 0 1.25rem;">
            <span class="crumb-root">📁 Current_Affairs_Vault</span>
            <span class="crumb-sep">›</span>
            <span class="crumb-current" style="color:#0284c7; font-weight:700;">📖 MONTHLY_DIGESTS_VAULT/</span>
            <span class="crumb-count" style="margin-left:auto;">${monthly.length} Editions Available</span>
          </div>
        `;
      }
    }

    // 5. RENDER CONTENT AREA
    if (activeSec === 'weekly') {

      // CASE A: NO MONTH SELECTED -> DISPLAY ONLY MONTHS NAMES
      if (!selectedMonth) {
        contentArea.innerHTML = `
          <div style="margin-bottom:1.5rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:2px solid #e2e8f0; padding-bottom:0.5rem;">
              <div>
                <h3 style="font-size:1.3rem; color:#0a192f; margin:0; font-weight:800;">
                  🗓️ Select Month for Weekly Mock Tests
                </h3>
                <p style="margin:0.2rem 0 0 0; font-size:0.85rem; color:#64748b;">
                  Click on any month below to open that month's Weekly CBT Mock Tests and Capsules.
                </p>
              </div>
            </div>

            <!-- Months Grid -->
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1.25rem;">
              ${months.map(m => {
                const monthMocks = weekly.filter(w => (w.month || '').trim().toLowerCase() === m.name.trim().toLowerCase());
                const count = monthMocks.length || m.count || 4;
                return `
                  <div class="ca-month-card" onclick="App.selectCaMonth('${m.name}')" style="cursor:pointer; background:#fff; border:2px solid ${hasBatch ? '#0284c7' : '#e2e8f0'}; border-radius:14px; padding:1.25rem 1.4rem; transition:all 0.25s ease; box-shadow:0 4px 14px rgba(0,0,0,0.05); display:flex; flex-direction:column; position:relative; overflow:hidden;">
                    ${m.isCurrent ? `<div style="position:absolute; top:0; right:0; background:#0284c7; color:#fff; font-size:0.65rem; font-weight:800; padding:0.2rem 0.65rem; border-bottom-left-radius:8px;">ACTIVE MONTH</div>` : ''}
                    
                    <div style="display:flex; align-items:center; gap:0.9rem; margin-bottom:0.85rem;">
                      <div style="width:52px; height:52px; border-radius:12px; background:${hasBatch ? '#eff6ff' : '#f8fafc'}; color:${hasBatch ? '#0284c7' : '#64748b'}; font-size:1.75rem; display:flex; align-items:center; justify-content:center; border:1px solid ${hasBatch ? '#bfdbfe' : '#cbd5e1'};">
                        ${hasBatch ? (m.icon || '🗓️') : '🔒'}
                      </div>
                      <div>
                        <span class="batch-badge" style="background:${hasBatch ? '#dbeafe' : '#fee2e2'}; color:${hasBatch ? '#1d4ed8' : '#dc2626'}; font-size:0.75rem; font-weight:700;">
                          ${hasBatch ? (m.badge || `${count} Weekly Mocks`) : '🔒 PAID BATCH ONLY'}
                        </span>
                        <h3 style="margin:0.25rem 0 0.1rem 0; font-size:1.3rem; color:#0a192f; font-weight:900;">${m.name}</h3>
                      </div>
                    </div>

                    <p style="margin:0 0 1rem 0; font-size:0.82rem; color:#64748b; line-height:1.4;">
                      Contains Week 01, Week 02, Week 03 & Week 04 CBT Mock Tests with detailed solutions & PDF capsules.
                    </p>

                    <div style="margin-top:auto; display:flex; justify-content:space-between; align-items:center; border-top:1px solid #f1f5f9; padding-top:0.75rem;">
                      <span style="font-size:0.85rem; font-weight:700; color:${hasBatch ? '#0284c7' : '#dc2626'};">
                        ${hasBatch ? `Explore Weekly Mocks (${count})` : '🔒 Unlock Batch for ₹99'}
                      </span>
                      <span style="font-size:1.25rem; font-weight:900; color:${hasBatch ? '#0284c7' : '#dc2626'}; transition:transform 0.2s ease;">→</span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      } 
      // CASE B: MONTH SELECTED
      else {
        // STRICT PAID GATE: If student is logged in but hasn't paid, do NOT show the mocks!
        if (!hasBatch && !isAdmin) {
          contentArea.innerHTML = `
            <div style="max-width:680px; margin:2rem auto; background:#ffffff; border:2px solid #ef4444; border-radius:16px; padding:2.2rem 1.75rem; box-shadow:0 12px 30px rgba(0,0,0,0.08); text-align:center;">
              <div style="width:72px; height:72px; margin:0 auto 1.25rem; border-radius:50%; background:#fee2e2; display:flex; align-items:center; justify-content:center; font-size:2.4rem; border:2px solid #fecaca;">
                🔒
              </div>
              <span class="batch-badge" style="background:#fee2e2; color:#dc2626; font-weight:800; font-size:0.85rem; padding:0.35rem 0.9rem; border-radius:20px;">
                🔒 CONTENT LOCKED • BATCH ENROLLMENT REQUIRED
              </span>
              <h3 style="font-size:1.4rem; color:#0a192f; margin:1rem 0 0.5rem; font-weight:900;">
                ${selectedMonth} Weekly Mock Tests & Capsules
              </h3>
              <p style="color:#475569; font-size:0.95rem; line-height:1.6; max-width:540px; margin:0 auto 1.5rem;">
                प्रिय <strong>${user.name || 'Candidate'}</strong>, यह Current Affairs स्पेशल बैच का एक्सक्लूसिव कंटेंट है। इसके सभी वीकली मॉक टेस्ट (CBT Mocks) और मंथली डाइजेस्ट केवल फीस (₹99) जमा करने के बाद ही अनलॉक होते हैं।
              </p>
              <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:1rem; max-width:500px; margin:0 auto 1.5rem; text-align:left; font-size:0.85rem; color:#334155;">
                <div>✓ <strong>Daily:</strong> Current Affairs Capsules & Briefs</div>
                <div>✓ <strong>Weekly:</strong> 16 High-Yield CBT Mock Tests (4 Mocks / Month)</div>
                <div>✓ <strong>Monthly:</strong> 70+ Pages Defence Digests + 200 Practice MCQs</div>
                <div>✓ <strong>Exam:</strong> Airforce Group X/Y, Navy SSR/AA, NDA & CDS</div>
              </div>
              <div style="display:flex; justify-content:center; gap:0.75rem; flex-wrap:wrap;">
                <button class="btn btn-primary" style="padding:0.7rem 1.6rem; font-size:0.98rem; font-weight:800; background:#16a34a; border-color:#16a34a; box-shadow:0 4px 14px rgba(22,163,74,0.35);" onclick="App.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', ${batchInfo.offerPrice || 99})">
                  ⚡ Unlock Full Batch for ₹${batchInfo.offerPrice || 99} Only
                </button>
                <button class="btn btn-outline" onclick="App.backToCaMonths()">
                  ← Back to Months
                </button>
              </div>
            </div>
          `;
          return;
        }

        // UNLOCKED VIEW (FOR PAID STUDENTS & ADMIN)
        const filteredWeekly = weekly.filter(w => (w.month || '').trim().toLowerCase() === selectedMonth.trim().toLowerCase());

        contentArea.innerHTML = `
          <div>
            <!-- Header with Back Button -->
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; margin-bottom:1.25rem; background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:0.85rem 1.25rem;">
              <div>
                <button class="btn btn-outline" onclick="App.backToCaMonths()" style="font-size:0.82rem; font-weight:700; padding:0.35rem 0.75rem; margin-bottom:0.35rem;">
                  ← Back to All Months
                </button>
                <h3 style="font-size:1.35rem; color:#0a192f; margin:0; font-weight:900;">
                  🗓️ ${selectedMonth} — Weekly Current Affairs Mocks
                </h3>
                <span style="font-size:0.82rem; color:#64748b;">Showing all weekly CBT simulation tests and capsule PDFs for this month</span>
              </div>
              <div style="font-size:0.82rem; font-weight:700; color:#0284c7; background:#eff6ff; border:1px solid #bfdbfe; padding:0.4rem 0.8rem; border-radius:8px;">
                Total Mocks: ${filteredWeekly.length}
              </div>
            </div>

            <!-- Weekly Cards Grid -->
            ${filteredWeekly.length === 0 ? `
              <div class="empty-folder-box" style="text-align:center; padding:3rem; background:#f8fafc; border-radius:12px; border:2px dashed #cbd5e1;">
                <p style="font-size:1.1rem; color:#64748b;">No weekly mocks found for ${selectedMonth} yet.</p>
                <button class="btn btn-outline" onclick="App.backToCaMonths()">← Return to Months List</button>
              </div>
            ` : `
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:1.25rem; margin-bottom:2.5rem;">
                ${filteredWeekly.map(w => `
                  <div class="content-card" style="border:1.5px solid #bfdbfe; border-radius:14px; box-shadow:0 4px 14px rgba(0,0,0,0.06); display:flex; flex-direction:column; background:#fff; overflow:hidden;">
                    <div class="content-card-body" style="padding:1.25rem; display:flex; flex-direction:column; height:100%;">
                      
                      <!-- Top Meta Header -->
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.5rem; flex-wrap:wrap;">
                        <span class="batch-badge" style="background:#0284c7; color:#fff; font-weight:800; font-size:0.75rem;">
                          ${w.week || 'Weekly Mock'}
                        </span>
                        <span style="font-size:0.75rem; color:#64748b; font-weight:600;">
                          🗓️ ${w.date || w.month}
                        </span>
                        <span class="batch-badge" style="background:#dcfce7; color:#15803d; font-weight:800; font-size:0.72rem;">
                          ✓ UNLOCKED
                        </span>
                      </div>

                      <!-- Title -->
                      <h3 style="font-size:1.15rem; color:#0a192f; margin:0.35rem 0 0.5rem 0; font-weight:800; line-height:1.35;">
                        ${w.title}
                      </h3>

                      <!-- Test Specs Row -->
                      <div style="display:flex; gap:0.75rem; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.4rem 0.65rem; margin-bottom:0.75rem; font-size:0.78rem; color:#334155; flex-wrap:wrap;">
                        <span>📝 <strong>${(w.mockQuestions && w.mockQuestions.length) || w.questionsCount || 15} Qs</strong></span>
                        <span>⏱️ <strong>${w.durationMins || (w.mockQuestions && w.mockQuestions.length) || 15} Mins</strong></span>
                        <span>⚖️ <strong>+1, -0.25 Marking</strong></span>
                        <span>📄 <strong>PDF Matched</strong></span>
                      </div>

                      <p style="margin:0 0 0.75rem 0; font-size:0.83rem; color:#475569; line-height:1.4;">
                        ${w.summary || ''}
                      </p>

                      <!-- Key Defence Highlights Box -->
                      ${(w.highlights && w.highlights.length > 0) ? `
                        <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:0.65rem 0.85rem; margin-bottom:1rem; font-size:0.8rem;">
                          <strong style="color:#166534; display:block; margin-bottom:0.3rem;">⚡ Major Topics Covered:</strong>
                          <ul style="margin:0; padding-left:1.15rem; color:#14532d; font-size:0.78rem; line-height:1.4;">
                            ${w.highlights.slice(0, 4).map(h => `<li>${h}</li>`).join('')}
                          </ul>
                        </div>
                      ` : ''}

                      <!-- Action Buttons -->
                      <div style="margin-top:auto; display:flex; flex-direction:column; gap:0.5rem;">
                        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                          <button class="btn btn-primary" style="flex:1; min-width:140px; font-weight:800; font-size:0.85rem; padding:0.55rem; background:#0284c7; border-color:#0284c7;" onclick="App.startCaWeeklyMock('${w.id}')">
                            🚀 Attempt Weekly CBT Mock
                          </button>
                          <button class="btn btn-defence" style="flex:1; min-width:140px; font-weight:700; font-size:0.82rem; padding:0.55rem;" onclick="App.downloadWatermarkedPdf('${w.pdfUrl}')">
                            📥 Capsule PDF
                          </button>
                        </div>

                        ${isAdmin ? `
                          <div style="display:flex; gap:0.5rem; margin-top:0.4rem; border-top:1px dashed #e2e8f0; padding-top:0.5rem;">
                            <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem;" onclick="App.openEditModal('current-affairs', '${w.id}', 'weekly')">
                              ✏️ Edit
                            </button>
                            <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('current-affairs', '${w.id}', 'weekly')">
                              🗑️ Delete
                            </button>
                          </div>
                        ` : ''}
                      </div>

                    </div>
                  </div>
                `).join('')}
              </div>
            `}
          </div>
        `;
      }

    } 
    // ACTIVE SECTION: MONTHLY COMPENDIUMS
    else if (activeSec === 'monthly') {
      contentArea.innerHTML = `
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; border-bottom:2px solid #e2e8f0; padding-bottom:0.5rem;">
            <div>
              <h3 style="font-size:1.3rem; color:#0a192f; margin:0; font-weight:800;">
                📖 Monthly Defence Digests & Revision Mock Sets
              </h3>
              <p style="margin:0.2rem 0 0 0; font-size:0.85rem; color:#64748b;">
                Comprehensive 70+ Page Monthly Compendiums covering all defence developments, bilateral summits, and 200 high-yield MCQs.
              </p>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:1.25rem; margin-bottom:2.5rem;">
            ${monthly.map(m => {
              const isUnlocked = hasBatch || isAdmin;
              return `
                <div class="content-card" style="border:1.5px solid ${isUnlocked ? '#bfdbfe' : '#e2e8f0'}; border-radius:14px; box-shadow:0 4px 14px rgba(0,0,0,0.06); display:flex; flex-direction:column; background:#fff; overflow:hidden;">
                  <div class="content-card-body" style="padding:1.25rem; display:flex; flex-direction:column; height:100%;">
                    
                    <!-- Header -->
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-bottom:0.5rem;">
                      <span class="batch-badge" style="background:#0284c7; color:#fff; font-weight:800; font-size:0.75rem;">
                        ${m.badge || 'Monthly Edition'}
                      </span>
                      <span style="font-size:0.75rem; color:#64748b; font-weight:600;">
                        📖 ${m.pages || 70} Pages • ${m.size || '6.5 MB'}
                      </span>
                    </div>

                    <h3 style="font-size:1.15rem; color:#0a192f; margin:0.35rem 0 0.5rem 0; font-weight:800; line-height:1.35;">
                      ${m.title}
                    </h3>

                    <p style="margin:0 0 0.85rem 0; font-size:0.83rem; color:#475569; line-height:1.4;">
                      ${m.summary || ''}
                    </p>

                    <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:0.6rem 0.8rem; margin-bottom:1rem; font-size:0.8rem; color:#1e40af;">
                      🎯 <strong>Includes ${m.questionsCount || 50}+ Monthly Revision MCQs</strong> matching all weekly PDFs + downloadable digest.
                    </div>

                    <!-- Actions -->
                    <div style="margin-top:auto; display:flex; flex-direction:column; gap:0.5rem;">
                      ${isUnlocked ? `
                        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                          ${m.month ? `
                            <button class="btn btn-primary" style="flex:1; min-width:140px; font-weight:800; font-size:0.85rem; padding:0.55rem; background:#0284c7; border-color:#0284c7;" onclick="App.startCaMonthlyMock('${m.month}')">
                              🚀 Attempt Mega Mock (${m.questionsCount || 50} Qs)
                            </button>
                          ` : ''}
                          <button class="btn btn-defence" style="flex:1; min-width:140px; font-weight:800; font-size:0.85rem; padding:0.55rem;" onclick="App.downloadWatermarkedPdf('${m.pdfUrl}')">
                            ⬇ Download Digest PDF
                          </button>
                        </div>
                      ` : `
                        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                          <button class="btn btn-primary" style="flex:1; min-width:140px; font-weight:800; font-size:0.85rem; padding:0.55rem; background:#16a34a; border-color:#16a34a;" onclick="App.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', ${batchInfo.offerPrice || 99})">
                            🔒 Unlock Monthly Digest (₹${batchInfo.offerPrice || 99})
                          </button>
                        </div>
                      `}

                      ${isAdmin ? `
                        <div style="display:flex; gap:0.5rem; margin-top:0.4rem; border-top:1px dashed #e2e8f0; padding-top:0.5rem;">
                          <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem;" onclick="App.openEditModal('current-affairs', '${m.id}', 'monthly')">
                            ✏️ Edit
                          </button>
                          <button class="btn btn-outline" style="flex:1; font-size:0.78rem; padding:0.3rem; color:#dc2626; border-color:#fca5a5;" onclick="App.deleteSectionItem('current-affairs', '${m.id}', 'monthly')">
                            🗑️ Delete
                          </button>
                        </div>
                      ` : ''}
                    </div>

                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }
  },

  // 11. My Courses / Student Library
  // "My Courses / My Library: जहाँ स्टूडेंट अपने खरीदे हुए 'Paid Courses' और 'Paid Test Series' देख सकें"
  renderMyCourses() {
    const coursesCont = document.getElementById('my-enrolled-courses');
    const testsCont = document.getElementById('my-enrolled-tests');

    const user = this.state.user;
    if (!user) {
      if (coursesCont) coursesCont.innerHTML = `<p>Please log in to view your library.</p>`;
      return;
    }

    const myCourses = this.state.courses.filter(c => (user.purchasedCourses || []).includes(c.id));
    const myTests = this.state.paidTestSeries.filter(s => (user.purchasedTests || []).includes(s.id));

    if (coursesCont) {
      const pendingBatches = user.pendingBatches || [];
      const hasPending = pendingBatches.length > 0;

      // Construct enrolled list including Phase-2 batches
      const enrolledItems = [...myCourses];
      if ((user.purchasedCourses || []).includes('phase2_1')) {
        enrolledItems.unshift({
          id: 'phase2_1',
          title: 'Airforce GD + SRT Special Batch (Flagship)',
          description: '60 Full-Length CBT SRT Mocks, 27 Official Lecture PDFs, and GD scripts.',
          isPhase2: true
        });
      }
      if ((user.purchasedCourses || []).includes('phase2_2') && !(user.purchasedCourses || []).includes('phase2_1')) {
        enrolledItems.unshift({
          id: 'phase2_2',
          title: 'AIRFORCE SRT Special Batch',
          description: '60 Full-Length CBT Simulation Tests & 27 Official Lecture Notes PDFs.',
          isPhase2: true
        });
      }

      let html = '';

      if (hasPending) {
        html += `
          <div style="grid-column: 1 / -1; background:#fffbeb; border:2px solid #f59e0b; border-radius:12px; padding:1.25rem; margin-bottom:1rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
              <div style="display:flex; align-items:center; gap:0.5rem;">
                <span style="font-size:1.4rem;">⏳</span>
                <strong style="color:#b45309; font-size:1.05rem;">Pending Batch Join Requests (${pendingBatches.length})</strong>
              </div>
              <span style="background:#fef3c7; color:#92400e; font-size:0.75rem; font-weight:800; padding:0.2rem 0.6rem; border-radius:20px;">
                UNDER VERIFICATION BY ADMIN
              </span>
            </div>
            <p style="font-size:0.88rem; color:#78350f; margin:0 0 1rem; line-height:1.5;">
              आपका बैच अनुरोध डायरेक्टर (शुभम सर) के पास वेरिफिकेशन के लिए पेंडिंग है। जैसे ही एडमिन परमिशन ग्रांट करेंगे, बैच का कंटेंट यहाँ अनलॉक हो जाएगा।
            </p>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:0.75rem;">
              ${pendingBatches.map(pb => `
                <div style="background:#fff; border:1px solid #fde68a; border-radius:8px; padding:0.85rem; box-shadow:0 2px 4px rgba(0,0,0,0.04);">
                  <strong style="color:#0a192f; display:block; font-size:0.95rem; margin-bottom:0.25rem;">${pb.itemTitle || pb.itemId}</strong>
                  <div style="font-size:0.8rem; color:#64748b; margin-bottom:0.5rem;">
                    Payable: <strong style="color:#15803d;">₹${pb.amount}</strong> • Ref: ${pb.paymentRef || 'TXN'} • ${pb.requestedAt || pb.date || 'Recent'}
                  </div>
                  <a href="https://wa.me/919876543210?text=Hello%20Shubham%20Sir,%20I%20have%20submitted%20my%20request%20for%20${encodeURIComponent(pb.itemTitle || pb.itemId)}.%20Please%20grant%20my%20permission." target="_blank" class="btn btn-outline" style="border-color:#25D366; color:#15803d; font-size:0.78rem; padding:0.35rem 0.65rem; text-decoration:none; display:inline-flex; align-items:center; gap:0.3rem;">
                    💬 WhatsApp Admin for Fast Permission
                  </a>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }

      if (enrolledItems.length === 0) {
        if (!hasPending) {
          html += `
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:2rem; text-align:center; color:#64748b; grid-column:1/-1;">
              <p>You have not enrolled in any paid course yet.</p>
              <button class="btn btn-primary" style="margin-top:0.75rem;" onclick="App.navigateTo('phase2')">Explore Phase-II & Defence Batches</button>
            </div>
          `;
        }
      } else {
        html += enrolledItems.map(c => `
          <div class="content-card">
            <div class="content-card-body">
              <span class="batch-badge" style="background:#dcfce7; color:#15803d;">✓ Permission Granted • Active</span>
              <h3>${c.title}</h3>
              <p>${c.description}</p>
              <div style="margin-top:auto; padding-top:1rem;">
                ${c.isPhase2 ? `
                  <button class="btn btn-defence" style="width:100%; font-weight:800;" onclick="App.openPhase2Viewer('${c.id}', 'srt-mocks')">
                    ▶ Enter Phase-II Classroom
                  </button>
                ` : `
                  <button class="btn btn-defence" style="width:100%; font-weight:800;" onclick="App.openCourseViewer('${c.id}')">
                    ▶ Open Course Classroom
                  </button>
                `}
              </div>
            </div>
          </div>
        `).join('');
      }

      coursesCont.innerHTML = html;
    }

    if (testsCont) {
      if (myTests.length === 0) {
        testsCont.innerHTML = `
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:2rem; text-align:center; color:#64748b;">
            <p>You have not unlocked any paid test series yet.</p>
            <button class="btn btn-primary" style="margin-top:0.75rem;" onclick="App.navigateTo('paid-test-series')">View Test Series</button>
          </div>
        `;
      } else {
        testsCont.innerHTML = myTests.map(s => `
          <div class="content-card">
            <div class="content-card-body">
              <span class="batch-badge" style="background:#dcfce7; color:#15803d;">Series Unlocked</span>
              <h3>${s.title}</h3>
              <p>Includes all upcoming mocks added by faculty.</p>
              <button class="btn btn-primary" style="margin-top:auto;" onclick="App.navigateTo('paid-test-series'); App.selectPtsCategory('${s.name}');">
                Take Mock Tests
              </button>
            </div>
          </div>
        `).join('');
      }
    }
  },

  // 12. ADMIN PANEL
  // "3. Admin Panel (For Coaching Owner/Staff)"
  // "Separate User and Admin Interface"
  async renderAdminPanel() {
    if (!this.state.user || this.state.user.role !== 'admin') {
      const pin = prompt('Enter Coaching Admin Passcode / Secret Name:');
      if (pin && (pin.toLowerCase() === 'skcadmin2026' || pin === 'skcadmin@2026' || pin === 'admin123')) {
        this.state.user = {
          id: 'usr_admin',
          name: 'SKC Admin',
          phone: '9876543210',
          email: 'Skcdefenceacademy@gmail.com',
          role: 'admin',
          adminPin: 'skcadmin2026',
          purchasedCourses: ['course_1', 'course_2', 'course_3', 'phase2_1', 'phase2_2', 'ebook_1'],
          purchasedTests: ['pts_airforce', 'pts_navy', 'pts_icg', 'pts_army']
        };
        localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
        localStorage.setItem('skc_admin_pin', 'skcadmin2026');
        this.updateUserUI();
      } else {
        alert('Access Denied: Only Coaching Owner/Admin is authorized.');
        this.navigateTo('home');
        return;
      }
    }

    // Fetch live users and orders
    try {
      const [uRes, oRes] = await Promise.all([
        fetch('/api/users?t=' + Date.now()).then(r => r.json()),
        fetch('/api/orders?t=' + Date.now()).then(r => r.json())
      ]);
      if (uRes.success) this.state.users = uRes.data;
      if (oRes.success) this.state.orders = oRes.data;
    } catch (e) {}

    this.switchAdminTab('overview');
  },

  switchAdminTab(tabName) {
    document.querySelectorAll('.admin-menu-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    const pane = document.getElementById('admin-pane-container');
    if (!pane) return;

    // Update pending badge in sidebar
    const pendingOrders = (this.state.orders || []).filter(o => o.status === 'PENDING_APPROVAL');
    const badge = document.getElementById('admin-pending-badge');
    if (badge) {
      badge.innerText = pendingOrders.length;
      badge.style.display = pendingOrders.length > 0 ? 'inline-block' : 'none';
    }

    if (tabName === 'overview') {
      const totalRevenue = (this.state.orders || []).reduce((acc, o) => acc + (o.amount || 0), 0);
      const allUsers = (this.state.users || []).filter(u => u.role !== 'admin');
      const gdSrtStudents = allUsers.filter(u => (u.purchasedCourses || []).includes('phase2_1')).length;
      const srtOnlyStudents = allUsers.filter(u => (u.purchasedCourses || []).includes('phase2_2')).length;
      pane.innerHTML = `
        <h3 style="font-size:1.35rem; color:#0a192f; margin-bottom:1.25rem;">Coaching Overview & Real-Time Statistics</h3>

        ${pendingOrders.length > 0 ? `
          <div style="background:#fffbeb; border:2px solid #f59e0b; border-radius:10px; padding:1.15rem 1.4rem; margin-bottom:1.5rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; box-shadow:0 4px 12px rgba(245,158,11,0.15);">
            <div style="display:flex; align-items:center; gap:0.75rem;">
              <span style="font-size:1.8rem;">🔔</span>
              <div>
                <strong style="color:#b45309; font-size:1.05rem; display:block;">Action Required: ${pendingOrders.length} Student Batch Join Request(s) Pending!</strong>
                <span style="color:#78350f; font-size:0.85rem;">Nobody can enter any batch until you review and personally click "Grant Permission".</span>
              </div>
            </div>
            <button class="btn btn-primary" style="background:#f59e0b; border-color:#f59e0b; color:#0a192f; font-weight:800; padding:0.6rem 1.25rem;" onclick="App.switchAdminTab('batch-requests')">
              👉 Review & Grant Permission (${pendingOrders.length})
            </button>
          </div>
        ` : ''}

        <div class="analytics-kpi-grid">
          <div class="kpi-tile" style="border-top:3px solid #0a192f;">
            <strong>${allUsers.length}</strong>
            <span>Total Students</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #0284c7;">
            <strong style="color:#0284c7;">${gdSrtStudents}</strong>
            <span>GD + SRT (₹99)</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #10b981;">
            <strong style="color:#10b981;">${srtOnlyStudents}</strong>
            <span>Only SRT (₹49)</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #16a34a;">
            <strong style="color:#16a34a;">₹${totalRevenue.toLocaleString()}</strong>
            <span>Total Revenue</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #6366f1;">
            <strong style="color:#6366f1;">${this.state.courses ? this.state.courses.length : 3}</strong>
            <span>Active Courses</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #f59e0b;">
            <strong style="color:#f59e0b;">${this.state.selections ? this.state.selections.length : 19}</strong>
            <span>Selection Heroes</span>
          </div>
        </div>

        <div style="margin-top:2rem;">
          <h4 style="font-size:1.1rem; color:#0a192f; margin-bottom:0.75rem;">Recent Student Transactions & Orders</h4>
          <div class="custom-table-wrapper">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Order ID</th>
                  <th>Student Name</th>
                  <th>Purchased Item</th>
                  <th>Amount</th>
                  <th>Gateway / Ref</th>
                  <th>Permission Status</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                ${(this.state.orders || []).map(o => {
                  let statusHtml = '<span style="background:#dcfce7; color:#15803d; padding:0.2rem 0.5rem; border-radius:4px; font-size:0.75rem; font-weight:700;">SUCCESS</span>';
                  if (o.status === 'PENDING_APPROVAL') {
                    statusHtml = '<span style="background:#fef3c7; color:#b45309; padding:0.2rem 0.5rem; border-radius:4px; font-size:0.75rem; font-weight:800;">⏳ PENDING APPROVAL</span>';
                  } else if (o.status === 'GRANTED') {
                    statusHtml = '<span style="background:#dcfce7; color:#15803d; padding:0.2rem 0.5rem; border-radius:4px; font-size:0.75rem; font-weight:800;">✓ GRANTED</span>';
                  } else if (o.status === 'REJECTED') {
                    statusHtml = '<span style="background:#fee2e2; color:#dc2626; padding:0.2rem 0.5rem; border-radius:4px; font-size:0.75rem; font-weight:800;">✕ REJECTED</span>';
                  }
                  return `
                    <tr>
                      <td><strong>${o.id}</strong></td>
                      <td>${o.studentName || 'Candidate'}</td>
                      <td>${o.item}</td>
                      <td><strong style="color:#10b981;">₹${o.amount}</strong></td>
                      <td>${o.gateway || 'UPI'}</td>
                      <td>${statusHtml}</td>
                      <td>${o.date}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } else if (tabName === 'batch-requests') {
      const orders = this.state.orders || [];
      const batchOrders = orders.filter(o => o.itemType === 'course' || (o.item && (o.item.includes('Batch') || o.item.includes('Course'))));
      const pendingCount = batchOrders.filter(o => o.status === 'PENDING_APPROVAL').length;
      const grantedCount = batchOrders.filter(o => o.status === 'GRANTED' || o.status === 'SUCCESS').length;
      const rejectedCount = batchOrders.filter(o => o.status === 'REJECTED').length;

      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem; flex-wrap:wrap; gap:0.75rem;">
          <div>
            <h3 style="font-size:1.35rem; color:#0a192f; margin-bottom:0.25rem;">📋 Batch Join Requests & Permission Manager</h3>
            <p style="color:#64748b; font-size:0.88rem;">
              Strict Access Control: Students cannot access Phase-II or paid batches until you review and click <strong>"✓ Grant Permission"</strong>.
            </p>
          </div>
          <button class="btn btn-outline" onclick="App.refreshAdminOrders()">🔄 Refresh Requests</button>
        </div>

        <!-- KPI Summary Cards -->
        <div class="analytics-kpi-grid" style="margin-bottom:1.5rem;">
          <div class="kpi-tile" style="border-top:3px solid #f59e0b; cursor:pointer;" onclick="App.filterBatchRequests('PENDING_APPROVAL')">
            <strong style="color:#d97706;">${pendingCount}</strong>
            <span>Pending Approvals (Action Required)</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #10b981; cursor:pointer;" onclick="App.filterBatchRequests('GRANTED')">
            <strong style="color:#10b981;">${grantedCount}</strong>
            <span>Active Granted Permissions</span>
          </div>
          <div class="kpi-tile" style="border-top:3px solid #0284c7; cursor:pointer;" onclick="App.filterBatchRequests('all')">
            <strong style="color:#0284c7;">${batchOrders.length}</strong>
            <span>Total Join Inquiries</span>
          </div>
        </div>

        <!-- Filter bar -->
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; flex-wrap:wrap; gap:0.5rem; background:#f8fafc; padding:0.6rem 0.85rem; border-radius:8px; border:1px solid #e2e8f0;">
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
            <button class="btn btn-outline batch-req-filter active" data-filter="all" style="font-size:0.8rem; padding:0.35rem 0.75rem;" onclick="App.filterBatchRequests('all')">All Requests (${batchOrders.length})</button>
            <button class="btn btn-outline batch-req-filter" data-filter="PENDING_APPROVAL" style="font-size:0.8rem; padding:0.35rem 0.75rem; border-color:#f59e0b; color:#b45309;" onclick="App.filterBatchRequests('PENDING_APPROVAL')">⏳ Pending Only (${pendingCount})</button>
            <button class="btn btn-outline batch-req-filter" data-filter="GRANTED" style="font-size:0.8rem; padding:0.35rem 0.75rem; border-color:#10b981; color:#15803d;" onclick="App.filterBatchRequests('GRANTED')">✓ Granted (${grantedCount})</button>
            <button class="btn btn-outline batch-req-filter" data-filter="REJECTED" style="font-size:0.8rem; padding:0.35rem 0.75rem; border-color:#ef4444; color:#dc2626;" onclick="App.filterBatchRequests('REJECTED')">✕ Rejected (${rejectedCount})</button>
          </div>
          <input type="text" id="batch-req-search" placeholder="Search student or phone..." oninput="App.filterBatchRequestsTable()" style="padding:0.35rem 0.75rem; font-size:0.82rem; border:1px solid #cbd5e1; border-radius:6px;">
        </div>

        <div class="custom-table-wrapper">
          <table class="data-table" id="batch-requests-table">
            <thead>
              <tr>
                <th>Candidate / Student</th>
                <th>Phone & WhatsApp</th>
                <th>Requested Batch</th>
                <th>Amount & UTR</th>
                <th>Submission Time</th>
                <th>Permission Status</th>
                <th>Owner Action</th>
              </tr>
            </thead>
            <tbody>
              ${batchOrders.length === 0 ? `
                <tr><td colspan="7" style="text-align:center; padding:2rem; color:#64748b;">No batch join requests recorded yet.</td></tr>
              ` : batchOrders.map(o => {
                const isPending = o.status === 'PENDING_APPROVAL';
                const isGranted = o.status === 'GRANTED' || o.status === 'SUCCESS';
                const cleanPhone = (o.studentPhone || '').replace(/[^0-9]/g, '');

                return `
                  <tr class="batch-req-row" data-status="${o.status || 'PENDING_APPROVAL'}" data-name="${(o.studentName || '').toLowerCase()}" data-phone="${o.studentPhone || ''}">
                    <td>
                      <strong style="color:#0a192f; font-size:0.95rem;">${o.studentName || 'Candidate'}</strong>
                      <div style="font-size:0.75rem; color:#64748b;">ID: ${o.id}</div>
                    </td>
                    <td>
                      <strong>${o.studentPhone || 'N/A'}</strong>
                      ${cleanPhone ? `
                        <div>
                          <a href="https://wa.me/91${cleanPhone}?text=Hello%20${encodeURIComponent(o.studentName || 'Candidate')},%20regarding%20your%20join%20request%20for%20${encodeURIComponent(o.item)}%20at%20SKC%20Defence%20Academy..." target="_blank" style="display:inline-flex; align-items:center; gap:3px; margin-top:3px; padding:2px 7px; background:#25D366; color:#fff; font-size:0.72rem; border-radius:4px; text-decoration:none; font-weight:700;">
                            💬 WhatsApp Chat
                          </a>
                        </div>
                      ` : ''}
                    </td>
                    <td>
                      <strong style="color:#0284c7; font-size:0.9rem;">${o.item}</strong>
                      <div style="font-size:0.75rem; color:#64748b;">Batch ID: ${o.itemId || 'course'}</div>
                    </td>
                    <td>
                      <strong style="color:#10b981; font-size:0.95rem;">₹${o.amount}</strong>
                      <div style="font-size:0.75rem; color:#64748b; font-family:monospace;">${o.paymentRef || 'TXN'}</div>
                      <span style="font-size:0.72rem; color:#475569;">(${o.gateway || 'UPI'})</span>
                    </td>
                    <td>
                      <span style="font-size:0.8rem; color:#475569;">${o.date}</span>
                    </td>
                    <td>
                      ${isPending ? `
                        <span style="background:#fef3c7; color:#b45309; padding:3px 8px; border-radius:20px; font-size:0.75rem; font-weight:800; border:1px solid #fde68a;">
                          ⏳ PENDING APPROVAL
                        </span>
                      ` : (isGranted ? `
                        <span style="background:#dcfce7; color:#15803d; padding:3px 8px; border-radius:20px; font-size:0.75rem; font-weight:800; border:1px solid #bbf7d0;">
                          ✓ PERMISSION GRANTED
                        </span>
                      ` : `
                        <span style="background:#fee2e2; color:#dc2626; padding:3px 8px; border-radius:20px; font-size:0.75rem; font-weight:800; border:1px solid #fecaca;">
                          ✕ REJECTED
                        </span>
                      `)}
                    </td>
                    <td>
                      <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                        ${isPending ? `
                          <button class="btn btn-primary" style="background:#10b981; border-color:#10b981; padding:0.35rem 0.65rem; font-size:0.75rem; font-weight:800;" onclick="App.approveOrder('${o.id}')" title="Grant access to student">
                            ✓ Grant Permission
                          </button>
                          <button class="btn btn-outline" style="color:#ef4444; border-color:#fca5a5; padding:0.35rem 0.55rem; font-size:0.75rem;" onclick="App.rejectOrder('${o.id}')" title="Reject request">
                            ✕ Reject
                          </button>
                        ` : (isGranted ? `
                          <button class="btn btn-outline" style="color:#ef4444; border-color:#fca5a5; padding:0.35rem 0.55rem; font-size:0.75rem;" onclick="App.revokeOrderAccess('${o.id}')" title="Revoke access">
                            ✕ Revoke Access
                          </button>
                        ` : `
                          <button class="btn btn-outline" style="color:#10b981; border-color:#86efac; padding:0.35rem 0.55rem; font-size:0.75rem;" onclick="App.approveOrder('${o.id}')" title="Re-grant permission">
                            ✓ Grant Access
                          </button>
                        `)}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (tabName === 'gd-classes') {
      const bGD = (this.state.phase2Batches || []).find(b => b.id === 'phase2_gd_yt');
      const classes = (bGD && bGD.gdClasses) ? bGD.gdClasses : [];

      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem; flex-wrap:wrap; gap:0.5rem;">
          <div>
            <h3 style="font-size:1.35rem; color:#0a192f; margin-bottom:0.25rem;">📹 Airforce GD YouTube Classes & PDFs Manager</h3>
            <p style="color:#64748b; font-size:0.88rem;">Upload YouTube GD class links and lecture PDFs here. Anything you upload is permanently saved in the database and instantly visible to all users.</p>
          </div>
          <button class="btn btn-outline" onclick="App.openGdBatchViewer()">👁️ Preview Public Student View</button>
        </div>

        <!-- Upload Form -->
        <div style="background:#ffffff; border:1.5px solid #cbd5e1; border-radius:12px; padding:1.5rem; margin-bottom:2rem; box-shadow:var(--shadow);">
          <h4 style="font-size:1.1rem; color:#0a192f; margin-bottom:1rem; display:flex; align-items:center; gap:0.4rem;">
            <span>📤 Upload & Publish New GD YouTube Class</span>
          </h4>
          <div id="gd-form-alert" style="display:none; margin-bottom:1rem; padding:0.75rem 1rem; border-radius:8px; font-weight:700;"></div>
          <form id="admin-gd-class-form" onsubmit="App.handleUploadGdClass(event)">
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1rem; margin-bottom:1rem;">
              <div>
                <label style="display:block; font-size:0.85rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Class / Lecture Title *</label>
                <input type="text" id="gd-form-title" class="form-control" placeholder="e.g. Airforce Phase-II GD Class 04: One Nation One Election Debate" required style="width:100%; padding:0.55rem 0.75rem; border:1px solid #cbd5e1; border-radius:8px;">
              </div>
              <div>
                <label style="display:block; font-size:0.85rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">GD Topic Name *</label>
                <input type="text" id="gd-form-topic" class="form-control" placeholder="e.g. Electoral Reforms & Governance" required style="width:100%; padding:0.55rem 0.75rem; border:1px solid #cbd5e1; border-radius:8px;">
              </div>
            </div>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1rem; margin-bottom:1rem;">
              <div>
                <label style="display:block; font-size:0.85rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">YouTube Video Link / URL *</label>
                <input type="text" id="gd-form-yturl" oninput="App.previewYoutubeThumbnail('gd')" class="form-control" placeholder="e.g. https://www.youtube.com/watch?v=... or https://youtu.be/..." required style="width:100%; padding:0.55rem 0.75rem; border:1px solid #cbd5e1; border-radius:8px;">
                <div id="gd-yt-preview-box" style="display:none; margin-top:0.6rem; background:#f0fdf4; border:1.5px solid #86efac; border-radius:8px; padding:0.75rem;"></div>
              </div>
              <div>
                <label style="display:block; font-size:0.85rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Upload Class Notes PDF File</label>
                <input type="file" id="gd-form-pdffile" accept=".pdf" style="width:100%; padding:0.45rem; border:1px solid #cbd5e1; border-radius:8px; background:#f8fafc;">
                <span style="font-size:0.75rem; color:#64748b;">Optional: select a PDF file, or leave empty to use default GD guide.</span>
              </div>
            </div>

            <div style="margin-bottom:1.25rem;">
              <label style="display:block; font-size:0.85rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Discussion Summary & Speaking Notes (Optional)</label>
              <textarea id="gd-form-notes" class="form-control" rows="2" placeholder="Key arguments, opening statement, and concluding remarks for students..." style="width:100%; padding:0.55rem 0.75rem; border:1px solid #cbd5e1; border-radius:8px;"></textarea>
            </div>

            <button type="submit" id="gd-upload-submit-btn" class="btn btn-primary" style="padding:0.65rem 1.5rem; font-size:0.92rem; font-weight:700;">
              🚀 Upload & Publish GD Class to All Users
            </button>
          </form>
        </div>

        <!-- Real-time List of Uploaded Classes -->
        <h4 style="font-size:1.15rem; color:#0a192f; margin-bottom:1rem;">📋 Currently Published GD Classes (${classes.length})</h4>
        <div class="custom-table-wrapper">
          <table class="data-table">
            <thead>
              <tr>
                <th>Video</th>
                <th>Lecture Title</th>
                <th>Topic</th>
                <th>PDF Notes</th>
                <th>Date</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${classes.map(c => `
                <tr>
                  <td>
                    <div style="position:relative; width:80px; height:45px; border-radius:4px; overflow:hidden; cursor:pointer;" onclick="App.playVideoModal('${c.youtubeId}', '${c.title.replace(/'/g, "\\'")}')">
                      <img src="${c.thumbnail || c.hqThumbnail || ('https://img.youtube.com/vi/' + (c.youtubeId || '') + '/hqdefault.jpg')}" alt="${(c.title || 'GD Class').replace(/"/g, '')}" class="yt-thumb-img" loading="lazy" decoding="async" onerror="if(this.dataset.fb!=='hq'&&'${c.youtubeId}'){this.dataset.fb='hq';this.src='https://img.youtube.com/vi/${c.youtubeId}/hqdefault.jpg'}else if(this.dataset.fb!=='logo'){this.dataset.fb='logo';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
                      <div style="position:absolute; inset:0; background:rgba(0,0,0,0.3); display:flex; align-items:center; justify-content:center; color:#fff; font-size:0.75rem;">▶</div>
                    </div>
                  </td>
                  <td><strong>${c.title}</strong></td>
                  <td><span style="background:#e0f2fe; color:#0369a1; padding:0.15rem 0.45rem; border-radius:4px; font-size:0.75rem;">${c.topic}</span></td>
                  <td>
                    <a href="javascript:void(0)" onclick="App.downloadWatermarkedPdf('${c.pdfUrl || '/uploads/pdfs/phase2_gd_guide.pdf'}')" style="color:#0284c7; font-size:0.82rem; text-decoration:none; font-weight:600;">
                      📄 ${c.pdfTitle || 'Notes.pdf'}
                    </a>
                  </td>
                  <td><span style="font-size:0.8rem; color:#64748b;">${c.date}</span></td>
                  <td>
                    <div style="display:flex; gap:0.4rem;">
                      <button class="btn btn-outline" style="padding:0.25rem 0.5rem; font-size:0.75rem;" onclick="App.playVideoModal('${c.youtubeId}', '${c.title.replace(/'/g, "\\'")}')">▶ Play</button>
                      <button class="btn btn-secondary" style="background:#fee2e2; color:#ef4444; padding:0.25rem 0.5rem; font-size:0.75rem;" onclick="App.deleteGdClass('${c.id}')">🗑️ Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (tabName === 'courses') {
      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem;">
          <h3 style="font-size:1.35rem; color:#0a192f;">Manage Paid Courses</h3>
          <button class="btn btn-primary" onclick="App.openAddCourseModal()">+ Create New Course</button>
        </div>
        <div class="custom-table-wrapper">
          <table class="data-table">
            <thead>
              <tr>
                <th>Course Name</th>
                <th>Category</th>
                <th>Price</th>
                <th>Videos</th>
                <th>PDFs</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${this.state.courses.map(c => `
                <tr>
                  <td><strong>${c.title}</strong></td>
                  <td>${c.category}</td>
                  <td>₹${c.price}</td>
                  <td>${c.videos ? c.videos.length : 0}</td>
                  <td>${c.pdfs ? c.pdfs.length : 0}</td>
                  <td>
                    <button class="btn btn-outline" style="padding:0.3rem 0.6rem; font-size:0.8rem;" onclick="App.openCourseViewer('${c.id}')">Manage Content</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (tabName === 'test-series') {
      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem;">
          <h3 style="font-size:1.35rem; color:#0a192f;">Test Series Content Manager</h3>
        </div>
        <p style="color:#64748b; font-size:0.9rem; margin-bottom:1.25rem;">
          Add mock test papers to official categories (Airforce, Navy, ICG, Army) or Free Tests.
        </p>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:1rem;">
          ${['Airforce', 'Navy', 'ICG', 'Army', 'Free Tests'].map(cat => `
            <div style="background:#f8fafc; border:1.5px solid #e2e8f0; border-radius:10px; padding:1.25rem;">
              <h4 style="color:#0a192f; margin-bottom:0.5rem;">${cat} ${cat === 'Free Tests' ? '' : 'Test Series'}</h4>
              <button class="btn btn-primary" style="width:100%; font-size:0.82rem;" onclick="App.openAddTestModal('${cat}')">
                + Add ${cat} Mock Test
              </button>
            </div>
          `).join('')}
        </div>
      `;
    } else if (tabName === 'users') {
      const allStudents = (this.state.users || []).filter(u => u.role !== 'admin');
      const paidStudents = allStudents.filter(u => (u.purchasedCourses || []).length > 0);
      const gdSrtStudents = allStudents.filter(u => (u.purchasedCourses || []).includes('phase2_1'));
      const srtOnlyStudents = allStudents.filter(u => (u.purchasedCourses || []).includes('phase2_2'));
      const freeStudents = allStudents.filter(u => (!u.purchasedCourses || u.purchasedCourses.length === 0));

      const courseBadgeMap = {
        'phase2_1': '<span style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">🎯 GD + SRT (₹99)</span>',
        'phase2_2': '<span style="background:#dcfce7; color:#15803d; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">🚀 Only SRT (₹49)</span>',
        'phase2_gd_yt': '<span style="background:#fef3c7; color:#92400e; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">📹 GD Free</span>',
        'course_1': '<span style="background:#ede9fe; color:#5b21b6; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">✈️ Airforce Complete</span>',
        'course_2': '<span style="background:#e0e7ff; color:#3730a3; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">⚓ Navy SSR/MR</span>',
        'course_3': '<span style="background:#fee2e2; color:#991b1b; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">🎖️ Army GD</span>',
        'ebook_1': '<span style="background:#f1f5f9; color:#334155; padding:2px 7px; border-radius:4px; font-weight:700; font-size:0.75rem; display:inline-block; margin:2px;">📖 E-Book</span>'
      };

      const examLabels = {
        'airforce': 'Airforce X/Y',
        'phase2': '🎯 Phase-II (GD & SRT)',
        'navy': '⚓ Navy SSR/MR',
        'army': '🎖️ Army GD',
        'icg': '🛡️ Coast Guard'
      };

      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; margin-bottom:1rem;">
          <div>
            <h3 style="font-size:1.35rem; color:#0a192f; margin:0 0 0.25rem;">👥 Registered Students & Admissions Directory</h3>
            <p style="color:#64748b; font-size:0.88rem; margin:0;">
              Real-time tracker of student signups, target exams, contact numbers, and batch enrollment status.
            </p>
          </div>
          <button class="btn btn-primary" onclick="App.refreshUsersList()" style="font-size:0.82rem; padding:0.4rem 0.85rem;">
            🔄 Refresh List
          </button>
        </div>

        <!-- Student Summary Cards -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:0.75rem; margin-bottom:1.25rem;">
          <div style="background:#0a192f; color:#fff; padding:0.9rem 1rem; border-radius:10px; border-left:4px solid #38bdf8;">
            <div style="font-size:0.75rem; color:#94a3b8; text-transform:uppercase;">Total Registered</div>
            <div style="font-size:1.4rem; font-weight:800; color:#fff;">${allStudents.length} Students</div>
          </div>
          <div style="background:#fff; border:1px solid #e2e8f0; padding:0.9rem 1rem; border-radius:10px; border-left:4px solid #0284c7; box-shadow:var(--shadow);">
            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase;">GD + SRT Batch (₹99)</div>
            <div style="font-size:1.4rem; font-weight:800; color:#0284c7;">${gdSrtStudents.length} Enrolled</div>
          </div>
          <div style="background:#fff; border:1px solid #e2e8f0; padding:0.9rem 1rem; border-radius:10px; border-left:4px solid #10b981; box-shadow:var(--shadow);">
            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase;">Only SRT Batch (₹49)</div>
            <div style="font-size:1.4rem; font-weight:800; color:#10b981;">${srtOnlyStudents.length} Enrolled</div>
          </div>
          <div style="background:#fff; border:1px solid #e2e8f0; padding:0.9rem 1rem; border-radius:10px; border-left:4px solid #f59e0b; box-shadow:var(--shadow);">
            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase;">Free / New Aspirants</div>
            <div style="font-size:1.4rem; font-weight:800; color:#f59e0b;">${freeStudents.length} Pending</div>
          </div>
        </div>

        <!-- Filter & Search Row -->
        <div style="display:flex; gap:0.75rem; margin-bottom:1rem; flex-wrap:wrap; align-items:center;">
          <input type="text" id="student-search-input" onkeyup="App.filterStudentsTable()" placeholder="🔍 Search by student name or mobile number..." style="flex:1; min-width:240px; padding:0.55rem 0.85rem; border:1px solid #cbd5e1; border-radius:8px; font-size:0.88rem;">
          <select id="student-exam-filter" onchange="App.filterStudentsTable()" style="padding:0.55rem 0.85rem; border:1px solid #cbd5e1; border-radius:8px; font-size:0.88rem; background:#fff; font-weight:600;">
            <option value="all">All Target Exams</option>
            <option value="phase2">Airforce Phase-II (GD & SRT)</option>
            <option value="airforce">Indian Airforce (Agniveer Vayu)</option>
            <option value="navy">Indian Navy (SSR / MR)</option>
            <option value="army">Indian Army (Agniveer GD)</option>
            <option value="icg">Indian Coast Guard (ICG)</option>
          </select>
        </div>

        <div class="custom-table-wrapper">
          <table class="data-table" id="students-table">
            <thead>
              <tr>
                <th>Student Name</th>
                <th>Mobile & Direct WhatsApp</th>
                <th>Target Exam</th>
                <th>Status & Batches</th>
                <th>Joined Date</th>
                <th>Access Control</th>
              </tr>
            </thead>
            <tbody>
              ${allStudents.length === 0 ? `
                <tr><td colspan="6" style="text-align:center; padding:2rem; color:#64748b;">No students registered yet. They will appear here immediately as they visit or log in.</td></tr>
              ` : allStudents.map(u => {
                const isPaid = (u.purchasedCourses || []).length > 0;
                const examText = examLabels[u.targetExam] || u.targetExam || 'Airforce X/Y';
                return `
                  <tr class="student-row" data-name="${(u.name || '').toLowerCase()}" data-phone="${u.phone || ''}" data-exam="${u.targetExam || 'airforce'}">
                    <td>
                      <strong style="color:#0a192f; font-size:0.95rem;">${u.name}</strong>
                      <div style="color:#64748b; font-size:0.75rem;">ID: ${u.id}</div>
                    </td>
                    <td>
                      <strong>${u.phone || 'N/A'}</strong><br>
                      ${u.phone ? `
                        <a href="https://wa.me/91${u.phone.replace(/[^0-9]/g, '')}?text=Hello%20${encodeURIComponent(u.name)},%20welcome%20to%20SKC%20Defence%20Academy!%20How%20is%20your%20defence%20preparation%20going?" target="_blank" style="display:inline-flex; align-items:center; gap:3px; margin-top:3px; padding:2px 8px; background:#25D366; color:#fff; font-size:0.72rem; border-radius:4px; text-decoration:none; font-weight:700;">
                          💬 Chat on WhatsApp
                        </a>
                      ` : ''}
                    </td>
                    <td>
                      <span style="background:#f1f5f9; color:#0f172a; padding:3px 8px; border-radius:20px; font-size:0.76rem; font-weight:700; border:1px solid #e2e8f0;">
                        ${examText}
                      </span>
                    </td>
                    <td>
                      <div style="margin-bottom:3px;">
                        ${isPaid ? `
                          <span style="background:#dcfce7; color:#15803d; padding:2px 6px; border-radius:4px; font-size:0.72rem; font-weight:800;">ENROLLED (PAID)</span>
                        ` : `
                          <span style="background:#fef3c7; color:#b45309; padding:2px 6px; border-radius:4px; font-size:0.72rem; font-weight:800;">FREE ASPIRANT</span>
                        `}
                      </div>
                      ${(u.purchasedCourses || []).length > 0
                        ? (u.purchasedCourses || []).map(cId => courseBadgeMap[cId] || `<span style="font-size:0.75rem;">${cId}</span>`).join('')
                        : '<span style="color:#94a3b8; font-size:0.78rem;">No paid batch yet</span>'}
                    </td>
                    <td>
                      <span style="font-size:0.8rem; color:#64748b;">${u.joinedDate || 'Recent'}</span>
                    </td>
                    <td>
                      <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
                        <button class="btn btn-defence" style="padding:0.35rem 0.65rem; font-size:0.75rem;" onclick="App.grantUserAccessPrompt('${u.id}')" title="Grant course or batch access">
                          + Grant
                        </button>
                        ${isPaid ? `
                          <button class="btn btn-outline" style="padding:0.35rem 0.65rem; font-size:0.75rem; color:#ef4444; border-color:#fca5a5;" onclick="App.revokeUserAccessPrompt('${u.id}')" title="Revoke batch access">
                            ✕ Revoke
                          </button>
                        ` : ''}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (tabName === 'selections') {
      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem; flex-wrap:wrap; gap:0.6rem;">
          <div>
            <h3 style="font-size:1.35rem; color:#0a192f; margin:0;">Manage "OUR Selections" Slideshow</h3>
            <span style="font-size:0.8rem; color:#64748b;">Total Candidate Heroes: ${(this.state.selections || []).length}</span>
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            ${(this.state.selections && this.state.selections.length > 0) ? `
              <button class="btn btn-outline" style="color:#dc2626; border-color:#fca5a5; font-size:0.82rem; padding:0.4rem 0.8rem;" onclick="App.clearAllSelections()">
                🗑️ Clear All Selections (${this.state.selections.length})
              </button>
            ` : ''}
            <button class="btn btn-primary" onclick="App.openAddSelectionModal()">+ Add New Selection Hero</button>
          </div>
        </div>
        ${(!this.state.selections || this.state.selections.length === 0) ? `
          <div style="background:#fff; border:2px dashed #cbd5e1; border-radius:12px; padding:3rem 1.5rem; text-align:center; color:#64748b;">
            <div style="font-size:2.5rem; margin-bottom:0.5rem;">🏆</div>
            <h4 style="color:#0f172a; margin-bottom:0.3rem;">No Selections in Slideshow</h4>
            <p style="font-size:0.88rem; max-width:440px; margin:0 auto 1.25rem;">
              All default selections have been removed. Add real successful students from your academy using the button above.
            </p>
            <button class="btn btn-primary" onclick="App.openAddSelectionModal()">+ Add First Selection Hero</button>
          </div>
        ` : `
          <div class="custom-table-wrapper">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Photo</th>
                  <th>Candidate Name</th>
                  <th>Exam</th>
                  <th>Intake / Batch</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${this.state.selections.map(s => `
                  <tr>
                    <td><img src="${s.image || '/uploads/logo.png'}" alt="${s.name}" class="admin-selection-photo" loading="lazy" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.style.objectFit='contain';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}"></td>
                    <td><strong>${s.name}</strong></td>
                    <td>${s.exam}</td>
                    <td>${s.intake}</td>
                    <td>
                      <button class="btn btn-secondary" style="background:#fee2e2; color:#ef4444; padding:0.25rem 0.5rem; font-size:0.75rem;" onclick="App.deleteSelection('${s.id}')">
                        Remove
                      </button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      `;
    } else if (tabName === 'traffic') {
      this.renderAdminTrafficTab(pane);
    } else if (tabName === 'leaderboards') {
      this.renderAdminLeaderboardsTab(pane);
    }
  },

  async renderAdminTrafficTab(pane) {
    pane.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; margin-bottom:1.25rem;">
        <div>
          <h3 style="font-size:1.35rem; color:#0a192f; margin:0; font-weight:800;">
            📈 Live Website Traffic & Visitor Analytics
          </h3>
          <p style="margin:0.2rem 0 0 0; font-size:0.85rem; color:#64748b;">
            Real-time tracking of students visiting SKC Defence Academy platform
          </p>
        </div>
        <button class="btn btn-primary" onclick="App.switchAdminTab('traffic')" style="font-size:0.82rem; padding:0.4rem 0.9rem;">
          🔄 Refresh Live Traffic
        </button>
      </div>

      <div id="admin-traffic-content">
        <div style="text-align:center; padding:2rem; color:#64748b;">⏳ Loading live traffic metrics...</div>
      </div>
    `;

    try {
      const pin = localStorage.getItem('skc_admin_pin') || 'skcadmin2026';
      const res = await fetch('/api/admin/traffic', {
        headers: { 'x-admin-pin': pin }
      }).then(r => r.json());

      if (!res.success) throw new Error(res.message);
      const data = res.data;

      const contentEl = document.getElementById('admin-traffic-content');
      if (!contentEl) return;

      const mobileCount = (data.deviceStats && data.deviceStats.Mobile) || 0;
      const desktopCount = (data.deviceStats && data.deviceStats.Desktop) || 0;
      const totalDevices = mobileCount + desktopCount || 1;
      const mobilePct = Math.round((mobileCount / totalDevices) * 100);
      const desktopPct = 100 - mobilePct;

      contentEl.innerHTML = `
        <!-- KPI Row -->
        <div class="analytics-kpi-grid">
          <div class="kpi-tile" style="border-top:3px solid #10b981; position:relative;">
            <div style="display:inline-flex; align-items:center; gap:0.4rem; justify-content:center;">
              <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:#10b981; box-shadow:0 0 0 4px rgba(16,185,129,0.25);"></span>
              <strong style="color:#10b981; font-size:1.85rem;">${data.activeUsersNow || 1}</strong>
            </div>
            <span>🟢 Live Active Users Now</span>
          </div>

          <div class="kpi-tile" style="border-top:3px solid #0284c7;">
            <strong style="color:#0284c7; font-size:1.85rem;">${data.todayVisits || 0}</strong>
            <span>👥 Today's Total Visits</span>
          </div>

          <div class="kpi-tile" style="border-top:3px solid #8b5cf6;">
            <strong style="color:#8b5cf6; font-size:1.85rem;">${data.totalVisits || 0}</strong>
            <span>📈 All-Time Total Visits</span>
          </div>

          <div class="kpi-tile" style="border-top:3px solid #f59e0b;">
            <strong style="color:#f59e0b; font-size:1.85rem;">${mobilePct}%</strong>
            <span>📱 Mobile vs Desktop (${desktopPct}%)</span>
          </div>
        </div>

        <!-- Two Column Breakdown -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:1.25rem; margin-top:1.5rem;">
          
          <!-- Popular Sections -->
          <div style="background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:1.25rem; box-shadow:0 4px 12px rgba(0,0,0,0.04);">
            <h4 style="margin:0 0 1rem 0; font-size:1.05rem; color:#0f172a; font-weight:800;">
              📑 Most Popular Sections
            </h4>
            <div style="display:flex; flex-direction:column; gap:0.85rem;">
              ${Object.entries(data.sectionVisits || {}).map(([sec, count]) => {
                const maxCount = Math.max(1, ...Object.values(data.sectionVisits || {}));
                const pct = Math.round((count / maxCount) * 100);
                return `
                  <div>
                    <div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:0.25rem;">
                      <strong style="color:#334155;">${sec}</strong>
                      <span style="color:#64748b; font-weight:700;">${count} views</span>
                    </div>
                    <div style="background:#f1f5f9; height:8px; border-radius:4px; overflow:hidden;">
                      <div style="background:#0284c7; height:100%; width:${pct}%; border-radius:4px;"></div>
                    </div>
                  </div>
                `;
              }).join('') || '<div style="color:#94a3b8; font-size:0.85rem;">No section data yet</div>'}
            </div>
          </div>

          <!-- Device Breakdown -->
          <div style="background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:1.25rem; box-shadow:0 4px 12px rgba(0,0,0,0.04);">
            <h4 style="margin:0 0 1rem 0; font-size:1.05rem; color:#0f172a; font-weight:800;">
              📱 Student Device Breakdown
            </h4>
            <div style="display:flex; flex-direction:column; gap:1rem;">
              <div>
                <div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:0.25rem;">
                  <span style="color:#334155;">📱 Mobile Users (Android & iOS)</span>
                  <strong style="color:#10b981;">${mobileCount} (${mobilePct}%)</strong>
                </div>
                <div style="background:#f1f5f9; height:8px; border-radius:4px; overflow:hidden;">
                  <div style="background:#10b981; height:100%; width:${mobilePct}%;"></div>
                </div>
              </div>
              <div>
                <div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:0.25rem;">
                  <span style="color:#334155;">💻 Desktop / Laptop Users</span>
                  <strong style="color:#6366f1;">${desktopCount} (${desktopPct}%)</strong>
                </div>
                <div style="background:#f1f5f9; height:8px; border-radius:4px; overflow:hidden;">
                  <div style="background:#6366f1; height:100%; width:${desktopPct}%;"></div>
                </div>
              </div>
              <div style="background:#f8fafc; border-radius:8px; padding:0.85rem; font-size:0.82rem; color:#475569; margin-top:auto;">
                💡 <strong>Traffic Insight:</strong> Over ${mobilePct}% of your candidates visit via mobile phones. All CBT mock tests and PDFs are mobile-optimized.
              </div>
            </div>
          </div>

        </div>

        <!-- Live Activity Log Table -->
        <div style="margin-top:1.5rem; background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:1.25rem; box-shadow:0 4px 12px rgba(0,0,0,0.04);">
          <h4 style="margin:0 0 0.85rem 0; font-size:1.05rem; color:#0f172a; font-weight:800;">
            🕒 Live Recent Activity Feed
          </h4>
          <div class="custom-table-wrapper">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Section Viewed</th>
                  <th>Device</th>
                  <th>Visitor IP</th>
                </tr>
              </thead>
              <tbody>
                ${(data.recentVisits || []).slice(0, 25).map(v => {
                  const d = new Date(v.time);
                  const timeFormatted = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                  return `
                    <tr>
                      <td style="color:#64748b; font-size:0.82rem;">${timeFormatted}</td>
                      <td><span style="background:#eff6ff; color:#1d4ed8; font-weight:700; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.8rem;">${v.section}</span></td>
                      <td style="font-size:0.82rem;">${v.device === 'Mobile' ? '📱 Mobile' : '💻 Desktop'}</td>
                      <td style="font-family:monospace; font-size:0.8rem; color:#64748b;">${v.ip}</td>
                    </tr>
                  `;
                }).join('') || '<tr><td colspan="4" style="text-align:center;">No visits recorded yet</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } catch (e) {
      const contentEl = document.getElementById('admin-traffic-content');
      if (contentEl) contentEl.innerHTML = `<div style="color:#dc2626; padding:1.5rem; background:#fee2e2; border-radius:8px;">Error loading traffic analytics: ${e.message}</div>`;
    }
  },

  async renderAdminLeaderboardsTab(pane) {
    pane.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; margin-bottom:1.25rem;">
        <div>
          <h3 style="font-size:1.35rem; color:#0a192f; margin:0; font-weight:800;">
            🏆 Daily Mock Test Leaderboards & Student Attempts
          </h3>
          <p style="margin:0.2rem 0 0 0; font-size:0.85rem; color:#64748b;">
            Track student scores, generate rankings, and copy pre-formatted results for Telegram with 1-click
          </p>
        </div>
        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
          <button class="btn btn-primary" onclick="App.switchAdminTab('leaderboards')" style="font-size:0.82rem; padding:0.4rem 0.9rem;">
            🔄 Refresh Rankings
          </button>
        </div>
      </div>

      <div id="admin-leaderboard-container">
        <div style="text-align:center; padding:2rem; color:#64748b;">⏳ Loading test attempts and leaderboards...</div>
      </div>
    `;

    try {
      const pin = localStorage.getItem('skc_admin_pin') || 'skcadmin2026';
      const res = await fetch('/api/admin/test-attempts', {
        headers: { 'x-admin-pin': pin }
      }).then(r => r.json());

      const attempts = res.data || [];
      const contentEl = document.getElementById('admin-leaderboard-container');
      if (!contentEl) return;

      const testMap = {};
      attempts.forEach(a => {
        if (!testMap[a.testId]) {
          testMap[a.testId] = {
            title: a.testTitle,
            attempts: []
          };
        }
        testMap[a.testId].attempts.push(a);
      });

      const testKeys = Object.keys(testMap);

      if (testKeys.length === 0) {
        contentEl.innerHTML = `
          <div style="background:#fff; border:2px dashed #cbd5e1; border-radius:12px; padding:3rem 1.5rem; text-align:center; color:#64748b;">
            <div style="font-size:2.5rem; margin-bottom:0.5rem;">📝</div>
            <h4 style="color:#0f172a; margin-bottom:0.3rem;">No Test Attempts Recorded Yet</h4>
            <p style="font-size:0.88rem; max-width:440px; margin:0 auto;">
              When students attempt the Daily Free SRT or Mock Tests, their scores, time, and rankings will appear here automatically.
            </p>
          </div>
        `;
        return;
      }

      contentEl.innerHTML = `
        <div style="display:flex; flex-direction:column; gap:1.75rem;">
          ${testKeys.map(testId => {
            const group = testMap[testId];
            const list = [...group.attempts].sort((a, b) => {
              if (b.score !== a.score) return b.score - a.score;
              return a.timeSpentSeconds - b.timeSpentSeconds;
            });
            const topScorer = list[0];

            return `
              <div style="background:#fff; border:1.5px solid #bfdbfe; border-radius:14px; padding:1.25rem 1.4rem; box-shadow:0 4px 14px rgba(0,0,0,0.05);">
                
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem; border-bottom:1px solid #f1f5f9; padding-bottom:0.75rem; margin-bottom:1rem;">
                  <div>
                    <span class="batch-badge" style="background:#0284c7; color:#fff; font-size:0.75rem; font-weight:800;">
                      📝 Daily Live Mock
                    </span>
                    <h3 style="margin:0.25rem 0 0.1rem 0; font-size:1.2rem; color:#0a192f; font-weight:800;">
                      ${group.title}
                    </h3>
                    <span style="font-size:0.8rem; color:#64748b;">
                      Total Candidates: <strong>${list.length}</strong> • Top Score: <strong>${topScorer ? `${topScorer.score}/${topScorer.maxMarks}` : 'N/A'}</strong>
                    </span>
                  </div>

                  <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                    <button class="btn btn-primary" style="background:#16a34a; border-color:#16a34a; font-weight:800; font-size:0.82rem; padding:0.45rem 1rem;" onclick="App.copyTelegramResult('${testId}')">
                      📋 Copy for Telegram
                    </button>
                    <button class="btn btn-outline" style="color:#dc2626; border-color:#fca5a5; font-size:0.8rem; padding:0.45rem 0.75rem;" onclick="App.resetTestAttempts('${testId}')">
                      🗑️ Reset Attempts
                    </button>
                  </div>
                </div>

                <!-- Leaderboard Table -->
                <div class="custom-table-wrapper">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Rank</th>
                        <th>Student Name</th>
                        <th>Mobile Number</th>
                        <th>Score</th>
                        <th>Accuracy</th>
                        <th>Time Spent</th>
                        <th>Attempted At</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${list.map((att, idx) => {
                        const rankIcon = idx === 0 ? '🥇 #1' : (idx === 1 ? '🥈 #2' : (idx === 2 ? '🥉 #3' : `#${idx + 1}`));
                        const rankStyle = idx === 0 ? 'color:#b45309; font-weight:900;' : (idx === 1 ? 'color:#475569; font-weight:800;' : (idx === 2 ? 'color:#b45309; font-weight:800;' : 'font-weight:700;'));
                        const d = new Date(att.submittedAt);
                        const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                        return `
                          <tr style="${idx < 3 ? 'background:#f8fafc;' : ''}">
                            <td style="${rankStyle}; font-size:0.92rem;">${rankIcon}</td>
                            <td><strong>${att.studentName}</strong></td>
                            <td style="font-family:monospace; color:#64748b;">${att.studentPhone}</td>
                            <td><strong style="color:#0284c7;">${att.score}</strong> / ${att.maxMarks}</td>
                            <td>${att.accuracy}%</td>
                            <td style="color:#64748b;">${att.timeSpentFormatted || `${att.timeSpentSeconds}s`}</td>
                            <td style="color:#64748b; font-size:0.82rem;">${timeStr}</td>
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>

              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (e) {
      const contentEl = document.getElementById('admin-leaderboard-container');
      if (contentEl) contentEl.innerHTML = `<div style="color:#dc2626; padding:1.5rem; background:#fee2e2; border-radius:8px;">Error: ${e.message}</div>`;
    }
  },

  async openLeaderboardModal(testId) {
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');
    if (!modalBody || !modalTitle) return;

    modalTitle.innerText = '🏆 All India + State Leaderboard';
    modalBody.innerHTML = `<div style="text-align:center; padding:2rem; color:#64748b;">⏳ Fetching live rankings...</div>`;
    this.openModal('generic-modal');

    try {
      const res = await fetch(`/api/tests/${testId}/leaderboard`).then(r => r.json());
      if (!res.success) throw new Error(res.message);
      const data = res.data;
      const list = data.leaderboard || [];

      if (list.length === 0) {
        modalBody.innerHTML = `
          <div style="text-align:center; padding:2.5rem 1rem; color:#64748b;">
            <div style="font-size:2.5rem; margin-bottom:0.5rem;">🎯</div>
            <h4 style="color:#0f172a; margin-bottom:0.3rem;">Be the First to Attempt!</h4>
            <p style="font-size:0.85rem; max-width:380px; margin:0 auto 1.25rem;">
              No one has attempted this mock test yet today. Start the test now to claim Rank 1!
            </p>
            <button class="btn btn-primary" onclick="App.closeModal('generic-modal'); App.startDailyLiveTest('${testId}')">
              🚀 Start Test Now
            </button>
          </div>
        `;
        return;
      }

      modalBody.innerHTML = `
        <div style="margin-bottom:1.25rem;">
          
          <!-- Top Stats Header -->
          <div style="background:linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color:#fff; border-radius:12px; padding:1.25rem; margin-bottom:1.25rem;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.5rem;">
              <span class="batch-badge" style="background:#10b981; color:#fff; font-weight:800; font-size:0.75rem;">
                🟢 DAILY LIVE WINDOW (10 AM - 5 PM)
              </span>
              <span style="font-size:0.8rem; color:#94a3b8;">
                Total Participants: <strong>${data.totalAttempts}</strong>
              </span>
            </div>
            
            <h3 style="font-size:1.25rem; margin:0 0 0.5rem 0; color:#fff; font-weight:800;">
              ${(list[0] && list[0].testTitle) || 'Daily Free CBT Mock'}
            </h3>

            <div style="display:flex; gap:1.25rem; flex-wrap:wrap; font-size:0.85rem; color:#cbd5e1; border-top:1px dashed rgba(255,255,255,0.2); padding-top:0.75rem; margin-top:0.5rem;">
              <div>🔥 Top Scorer: <strong style="color:#4ade80;">${data.topScorer ? `${data.topScorer.studentName} (${data.topScorer.score}/${data.topScorer.maxMarks})` : 'N/A'}</strong></div>
              <div>⚡ Average Score: <strong style="color:#38bdf8;">${data.averageScore}</strong></div>
              <div>🎯 Cutoff: <strong style="color:#fbbf24;">${data.cutoffMarks || '-'} Marks</strong></div>
            </div>
          </div>

          <!-- Telegram Action Bar -->
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; margin-bottom:1rem; flex-wrap:wrap;">
            <span style="font-size:0.85rem; font-weight:700; color:#0f172a;">
              <button class="btn btn-primary" style="font-size:0.8rem;padding:0.3rem 0.7rem;" onclick="App.filterLeaderboard('all')">🇮🇳 All India</button>
              <button class="btn btn-outline" style="font-size:0.8rem;padding:0.3rem 0.7rem;" onclick="App.filterLeaderboard('state')">📍 My State${(this.state.user && this.state.user.state) ? ' (' + this.state.user.state + ')' : ''}</button>
            </span>
            <button class="btn btn-primary" style="background:#0284c7; border-color:#0284c7; font-weight:800; font-size:0.82rem; padding:0.4rem 0.9rem;" onclick="App.copyTelegramResult('${testId}')">
              📋 Share / Copy for Telegram
            </button>
          </div>

          <!-- Table -->
          <div class="custom-table-wrapper" style="max-height:380px; overflow-y:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Candidate</th>
                  <th>State (State Rank)</th>
                  <th>Score</th>
                  <th>Accuracy</th>
                  <th>Time Taken</th>
                </tr>
              </thead>
              <tbody>
                ${list.map((att, idx) => {
                  const rankIcon = idx === 0 ? '🥇 #1' : (idx === 1 ? '🥈 #2' : (idx === 2 ? '🥉 #3' : `#${idx + 1}`));
                  const rowBg = idx === 0 ? 'background:#fefce8;' : (idx < 3 ? 'background:#f8fafc;' : '');
                  return `
                    <tr style="${rowBg}" data-state="${att.state || ''}">
                      <td><strong>${rankIcon}</strong></td>
                      <td><strong>${att.studentName}</strong></td>
                      <td>${att.state || '-'}${att.stateRank ? ' (#' + att.stateRank + ')' : ''}</td>
                      <td><strong style="color:#0284c7;">${att.score}</strong> / ${att.maxMarks} ${att.cutoffCleared ? '<span style="color:#15803d;font-weight:700;">✅</span>' : '<span style="color:#dc2626;font-weight:700;">❌</span>'}</td>
                      <td>${att.accuracy}%</td>
                      <td style="color:#64748b;">${att.timeSpentFormatted || `${att.timeSpentSeconds}s`}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>

        </div>
      `;
    } catch (e) {
      modalBody.innerHTML = `<div style="color:#dc2626; padding:1.5rem;">Error: ${e.message}</div>`;
    }
  },

  filterLeaderboard(mode) {
    const myState = (this.state.user && this.state.user.state) || localStorage.getItem('skc_student_state') || '';
    document.querySelectorAll('#generic-modal-body tr[data-state]').forEach(tr => {
      tr.style.display = (mode === 'all' || (myState && tr.dataset.state === myState)) ? '' : 'none';
    });
    if (mode === 'state' && !myState) alert('Pehle login karke apna State chuno, phir State Rank dikhegi.');
  },

  async copyTelegramResult(testId) {
    try {
      const res = await fetch(`/api/tests/${testId}/leaderboard`).then(r => r.json());
      if (!res.success) throw new Error(res.message);
      const data = res.data;
      const list = data.leaderboard || [];

      if (list.length === 0) {
        alert('No attempts recorded for this test yet.');
        return;
      }

      const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      const testTitle = (list[0] && list[0].testTitle) || 'Daily Free Mock Test';
      const topScorer = data.topScorer || list[0];

      let msg = `🎖️ *SKC DEFENCE ACADEMY* 🎖️\n`;
      msg += `📊 *DAILY LIVE MOCK TEST RESULT*\n`;
      msg += `📝 *Test:* ${testTitle}\n`;
      msg += `📅 *Date:* ${todayStr} | ⏰ *Window:* 10:00 AM - 05:00 PM\n`;
      msg += `━━━━━━━━━━━━━━━━━━━━━━\n`;
      msg += `🏆 *TOP SCORER:* ${topScorer.studentName} (${topScorer.score}/${topScorer.maxMarks})\n`;
      msg += `👥 *Total Candidates:* ${data.totalAttempts}\n`;
      msg += `⚡ *Average Score:* ${data.averageScore}\n`;
      msg += `━━━━━━━━━━━━━━━━━━━━━━\n`;
      msg += `*LEADERBOARD (Top Rankers):*\n\n`;

      list.slice(0, 20).forEach((att, idx) => {
        const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : (idx === 2 ? '🥉' : `${idx + 1}.`));
        msg += `${medal} *${att.studentName}* — ${att.score}/${att.maxMarks} (${att.accuracy}% acc, ${att.timeSpentFormatted})\n`;
      });

      if (list.length > 20) {
        msg += `\n...and ${list.length - 20} more candidates participated.\n`;
      }

      msg += `━━━━━━━━━━━━━━━━━━━━━━\n`;
      msg += `🔗 *Attempt Daily Tests on Website:*\nhttps://skc-defence-academy.onrender.com\n`;
      msg += `📱 *Helpline:* +91 8058010219\n`;

      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(msg);
        alert('✅ Telegram Result Formatted & Copied to Clipboard!\n\nYou can now directly paste it into your Telegram channel/group.');
      } else {
        const ta = document.createElement('textarea');
        ta.value = msg;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        alert('✅ Telegram Result Copied to Clipboard!');
      }
    } catch (e) {
      alert('Error copying Telegram result: ' + e.message);
    }
  },

  async resetTestAttempts(testId) {
    if (!confirm('Are you sure you want to clear/reset all attempts for this test? This is usually done before starting a new test day.')) return;
    try {
      const pin = localStorage.getItem('skc_admin_pin') || 'skcadmin2026';
      const res = await fetch(`/api/admin/test-attempts/${testId}`, {
        method: 'DELETE',
        headers: { 'x-admin-pin': pin }
      }).then(r => r.json());
      if (res.success) {
        alert('✅ Test attempts reset successfully.');
        this.switchAdminTab('leaderboards');
      } else {
        alert('Error: ' + res.message);
      }
    } catch (e) {
      alert('Network error: ' + e.message);
    }
  },

  async handleUploadGdClass(event) {
    event.preventDefault();
    const btn = document.getElementById('gd-upload-submit-btn');
    if (btn) {
      btn.disabled = true;
      btn.innerText = '⏳ Uploading & Saving to Database...';
    }

    try {
      const title = document.getElementById('gd-form-title').value.trim();
      const topic = document.getElementById('gd-form-topic').value.trim();
      const youtubeUrl = document.getElementById('gd-form-yturl').value.trim();
      const notes = document.getElementById('gd-form-notes').value.trim();
      const fileInput = document.getElementById('gd-form-pdffile');

      const formData = new FormData();
      formData.append('title', title);
      formData.append('topic', topic);
      formData.append('youtubeUrl', youtubeUrl);
      formData.append('notes', notes);

      if (fileInput && fileInput.files && fileInput.files[0]) {
        formData.append('pdfFile', fileInput.files[0]);
      } else {
        formData.append('existingPdfUrl', '/uploads/pdfs/phase2_gd_guide.pdf');
        formData.append('pdfTitle', title + ' Class Notes.pdf');
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch('/api/phase2/gd-classes', {
        method: 'POST',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: formData
      });
      const data = await res.json();

      if (data.success) {
        const alertBox = document.getElementById('gd-form-alert');
        if (alertBox) {
          alertBox.style.display = 'block';
          alertBox.style.background = '#dcfce7';
          alertBox.style.color = '#15803d';
          alertBox.style.border = '1px solid #86efac';
          alertBox.innerHTML = '✅ Success! GD YouTube Class & PDF uploaded and published successfully. All students and users can now view it.';
        }
        // Refresh Phase-II batches in state
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        setTimeout(() => {
          this.switchAdminTab('gd-classes');
          this.renderPhase2();
        }, 1000);
      } else {
        const alertBox = document.getElementById('gd-form-alert');
        if (alertBox) {
          alertBox.style.display = 'block';
          alertBox.style.background = '#fee2e2';
          alertBox.style.color = '#dc2626';
          alertBox.innerHTML = '❌ Upload Failed: ' + (data.message || 'Unknown error');
        }
      }
    } catch (err) {
      console.error(err);
      const alertBox = document.getElementById('gd-form-alert');
      if (alertBox) {
        alertBox.style.display = 'block';
        alertBox.style.background = '#fee2e2';
        alertBox.style.color = '#dc2626';
        alertBox.innerHTML = '❌ Error: ' + err.message;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerText = '🚀 Upload & Publish GD Class to All Users';
      }
    }
  },

  async deleteGdClass(classId) {
    if (!confirm('Are you sure you want to delete this GD class? It will be permanently removed from all users.')) {
      return;
    }

    try {
      const res = await fetch('/api/phase2/gd-classes/' + classId, {
        method: 'DELETE',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        }
      });
      const data = await res.json();
      if (data.success) {
        alert('Class deleted successfully.');
        // Refresh Phase-II batches in state
        const p2Res = await fetch('/api/phase2').then(r => r.json());
        if (p2Res.success) {
          this.state.phase2Batches = p2Res.batches;
        }
        if (this.state.activeView === 'admin-panel') {
          this.switchAdminTab('gd-classes');
        } else {
          this.renderPhase2();
          const modal = document.getElementById('generic-modal');
          if (modal && modal.classList.contains('open')) {
            this.openGdBatchViewer();
          }
        }
      } else {
        alert('Failed to delete class: ' + (data.message || 'Unknown error'));
      }
    } catch (err) {
      alert('Error deleting class: ' + err.message);
    }
  },

  async deleteSelection(id) {
    if (!confirm('Are you sure you want to delete this selection from slideshow?')) return;
    await fetch(`/api/selections/${id}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Pin': this.getAdminPin() }
    });
    this.state.selections = this.state.selections.filter(s => s.id !== id);
    this.renderOurSelectionsSlideshow();
    this.switchAdminTab('selections');
  },

  async clearAllSelections() {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to remove ALL selections from the slideshow? This cannot be undone.')) return;
    try {
      const res = await fetch('/api/selections-all/clear', {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());
      if (res.success) {
        this.state.selections = [];
        this.renderOurSelectionsSlideshow();
        this.switchAdminTab('selections');
        alert('All selections cleared successfully.');
      } else {
        alert(res.message || 'Failed to clear selections.');
      }
    } catch (e) {
      alert('Error clearing selections: ' + e.message);
    }
  },

  filterStudentsTable() {
    const search = (document.getElementById('student-search-input')?.value || '').toLowerCase().trim();
    const examFilter = document.getElementById('student-exam-filter')?.value || 'all';
    document.querySelectorAll('.student-row').forEach(row => {
      const name = row.getAttribute('data-name') || '';
      const phone = row.getAttribute('data-phone') || '';
      const exam = row.getAttribute('data-exam') || '';
      const matchesSearch = !search || name.includes(search) || phone.includes(search);
      const matchesExam = examFilter === 'all' || exam === examFilter;
      row.style.display = (matchesSearch && matchesExam) ? '' : 'none';
    });
  },

  async refreshUsersList() {
    try {
      const uRes = await fetch('/api/users').then(r => r.json());
      if (uRes.success) {
        this.state.users = uRes.data;
        this.switchAdminTab('users');
      }
    } catch (e) {
      alert('Error fetching users: ' + e.message);
    }
  },

  grantUserAccessPrompt(userId) {
    const courseId = prompt('Enter Course ID to grant (e.g., phase2_1 [GD+SRT ₹99], phase2_2 [Only SRT ₹49], course_1, course_2, course_3):', 'phase2_1');
    if (!courseId) return;

    fetch(`/api/users/${userId}/grant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Pin': this.getAdminPin()
      },
      body: JSON.stringify({ type: 'course', itemId: courseId })
    }).then(r => r.json()).then(res => {
      alert('Course / Batch access successfully granted!');
      this.refreshUsersList();
    });
  },

  revokeUserAccessPrompt(userId) {
    const courseId = prompt('Enter Course ID to revoke (e.g. phase2_1, phase2_2, course_1, course_2, course_3):', 'phase2_1');
    if (!courseId) return;

    fetch(`/api/users/${userId}/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Pin': this.getAdminPin()
      },
      body: JSON.stringify({ type: 'course', itemId: courseId })
    }).then(r => r.json()).then(res => {
      alert('Batch access revoked successfully.');
      this.refreshUsersList();
    });
  },

  async refreshAdminOrders() {
    try {
      const [uRes, oRes] = await Promise.all([
        fetch('/api/users?t=' + Date.now()).then(r => r.json()),
        fetch('/api/orders?t=' + Date.now()).then(r => r.json())
      ]);
      if (uRes.success) this.state.users = uRes.data;
      if (oRes.success) this.state.orders = oRes.data;
      this.switchAdminTab('batch-requests');
    } catch (e) {
      alert('Error refreshing requests: ' + e.message);
    }
  },

  async approveOrder(orderId) {
    if (!orderId) return;
    try {
      const res = await fetch(`/api/orders/${orderId}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin()
        }
      }).then(r => r.json());

      if (res.success) {
        alert(`✅ PERMISSION GRANTED!\n\nOrder ID: ${orderId}\nCandidate: ${res.order.studentName || 'Student'}\nBatch: ${res.order.item}\n\nThe student can now access the full classroom!`);
        await this.refreshAdminOrders();
      } else {
        alert('Failed to grant permission: ' + (res.message || 'Unknown error'));
      }
    } catch (err) {
      alert('Network error approving order: ' + err.message);
    }
  },

  async rejectOrder(orderId) {
    if (!orderId) return;
    if (!confirm(`Are you sure you want to reject join request ${orderId}?`)) return;
    try {
      const res = await fetch(`/api/orders/${orderId}/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin()
        }
      }).then(r => r.json());

      if (res.success) {
        alert(`Join request ${orderId} has been rejected.`);
        await this.refreshAdminOrders();
      } else {
        alert('Failed to reject order: ' + (res.message || 'Unknown error'));
      }
    } catch (err) {
      alert('Network error rejecting order: ' + err.message);
    }
  },

  async revokeOrderAccess(orderId) {
    const order = (this.state.orders || []).find(o => o.id === orderId);
    if (!order) return;
    if (!confirm(`Are you sure you want to revoke access for ${order.studentName} from ${order.item}?`)) return;

    const user = (this.state.users || []).find(u => 
      (order.userId && u.id === order.userId) ||
      (order.studentPhone && u.phone === order.studentPhone) ||
      (u.name && u.name.toLowerCase() === (order.studentName || '').toLowerCase())
    );

    if (user && order.itemId) {
      await fetch(`/api/users/${user.id}/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: JSON.stringify({ type: 'course', itemId: order.itemId })
      });
    }

    await fetch(`/api/orders/${orderId}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Pin': this.getAdminPin()
      }
    });

    alert('Access revoked successfully.');
    await this.refreshAdminOrders();
  },

  filterBatchRequests(filterStatus) {
    document.querySelectorAll('.batch-req-filter').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === filterStatus);
    });

    document.querySelectorAll('.batch-req-row').forEach(row => {
      const rowStatus = row.getAttribute('data-status') || '';
      if (filterStatus === 'all') {
        row.style.display = '';
      } else if (filterStatus === 'GRANTED') {
        row.style.display = (rowStatus === 'GRANTED' || rowStatus === 'SUCCESS') ? '' : 'none';
      } else {
        row.style.display = (rowStatus === filterStatus) ? '' : 'none';
      }
    });
  },

  filterBatchRequestsTable() {
    const q = (document.getElementById('batch-req-search')?.value || '').toLowerCase().trim();
    document.querySelectorAll('.batch-req-row').forEach(row => {
      const name = row.getAttribute('data-name') || '';
      const phone = row.getAttribute('data-phone') || '';
      const matches = !q || name.includes(q) || phone.includes(q);
      row.style.display = matches ? '' : 'none';
    });
  },

  openAddCourseModal() {
    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = 'Create New Defence Course';

    modalBody.innerHTML = `
      <form onsubmit="App.saveNewCourse(event)">
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label" style="font-weight:700;">Course Title *</label>
          <input type="text" id="nc-title" class="form-control" placeholder="e.g. Airforce Agniveer Vayu Fast-Track Batch" required>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
          <div>
            <label class="form-label" style="font-weight:700;">Category</label>
            <select id="nc-category" class="form-control">
              <option value="Airforce">Airforce</option>
              <option value="Navy">Navy</option>
              <option value="Army">Army</option>
              <option value="Coast Guard">Coast Guard</option>
              <option value="Phase-II">Phase-II</option>
            </select>
          </div>
          <div>
            <label class="form-label" style="font-weight:700;">Badge</label>
            <input type="text" id="nc-badge" class="form-control" value="Comprehensive Batch">
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
          <div>
            <label class="form-label" style="font-weight:700;">Price (₹) *</label>
            <input type="number" id="nc-price" class="form-control" value="999" required>
          </div>
          <div>
            <label class="form-label" style="font-weight:700;">Original Price (₹)</label>
            <input type="number" id="nc-orig-price" class="form-control" value="1999">
          </div>
        </div>
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label" style="font-weight:700;">Course Description</label>
          <textarea id="nc-desc" class="form-control" rows="2" placeholder="Course highlights, target students, and syllabus coverage..."></textarea>
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%; padding:0.75rem; font-weight:800;">
          💾 Publish Course (Permanent)
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  async saveNewCourse(e) {
    e.preventDefault();
    const title = document.getElementById('nc-title').value.trim();
    const category = document.getElementById('nc-category').value;
    const badge = document.getElementById('nc-badge').value.trim();
    const price = Number(document.getElementById('nc-price').value);
    const originalPrice = Number(document.getElementById('nc-orig-price').value);
    const description = document.getElementById('nc-desc').value.trim();

    try {
      const res = await fetch('/api/courses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: JSON.stringify({ title, category, badge, price, originalPrice, description })
      }).then(r => r.json());

      if (res.success) {
        alert('Course created successfully!');
        this.state.courses.push(res.data);
        this.closeModal('generic-modal');
        this.switchAdminTab('courses');
        this.renderPaidCourses();
      } else {
        alert('Failed: ' + (res.message || 'Error creating course'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    }
  },

  openAddTestModal(category) {
    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = `Add New ${category} Mock Test`;

    modalBody.innerHTML = `
      <form id="add-test-form" onsubmit="App.saveNewTest(event, '${category}')">
        <!-- Test Header Configuration -->
        <div style="background:#f8fafc; border-radius:10px; padding:1.25rem; margin-bottom:1.25rem; border:1.5px solid #cbd5e1;">
          <h4 style="font-size:1.05rem; color:#0a192f; margin-bottom:0.75rem; font-weight:700;">📋 Test Configuration & Details</h4>
          
          <div class="form-group" style="margin-bottom:0.85rem;">
            <label class="form-label" style="font-weight:700;">Mock Test Title *</label>
            <input type="text" id="nt-title" class="form-control" required placeholder="e.g. ${category} Agniveer Full Length Mock 01" value="${category} Agniveer Full Length Mock Test">
          </div>
          
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:0.75rem;">
            <div class="form-group">
              <label class="form-label" style="font-size:0.82rem; font-weight:700;">Duration (Mins) *</label>
              <input type="number" id="nt-duration" class="form-control" value="45" min="5" max="180" required>
            </div>
            <div class="form-group">
              <label class="form-label" style="font-size:0.82rem; font-weight:700;">Total Marks *</label>
              <input type="number" id="nt-marks" class="form-control" value="50" min="1" required>
            </div>
            <div class="form-group">
              <label class="form-label" style="font-size:0.82rem; font-weight:700;">+ Marks / Correct</label>
              <input type="number" id="nt-pos-marks" class="form-control" value="1.0" step="0.25" onchange="App.refreshQuestionNumbers()" required>
            </div>
            <div class="form-group">
              <label class="form-label" style="font-size:0.82rem; font-weight:700;">- Marks / Wrong</label>
              <input type="number" id="nt-neg-marks" class="form-control" value="0.25" step="0.05" required>
            </div>
          </div>
        </div>

        <!-- Questions Manager Header -->
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.85rem; flex-wrap:wrap; gap:0.5rem;">
          <div>
            <h4 style="font-size:1.1rem; color:#0a192f; margin:0; display:flex; align-items:center; gap:0.5rem;">
              <span>📝 Test Questions</span>
              <span id="nt-q-counter" style="background:#0284c7; color:#fff; font-size:0.75rem; padding:0.15rem 0.55rem; border-radius:12px; font-weight:700;">1 Question Added</span>
            </h4>
            <p style="font-size:0.82rem; color:#64748b; margin:0.2rem 0 0;">Add questions one-by-one or use quick templates.</p>
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary" style="font-size:0.82rem; padding:0.4rem 0.75rem;" onclick="App.addSampleDefenceQuestions('${category}')">
              ⚡ Add 5 Quick Questions
            </button>
            <button type="button" class="btn btn-primary" style="font-size:0.82rem; padding:0.4rem 0.85rem; font-weight:700;" onclick="App.addBlankQuestionCard()">
              ➕ Add Question
            </button>
          </div>
        </div>

        <!-- Questions List Container -->
        <div id="nt-questions-list" style="display:flex; flex-direction:column; gap:1.15rem; margin-bottom:1.5rem; max-height:480px; overflow-y:auto; padding-right:0.25rem;">
          ${this.getQuestionBlockHtml(1, 'Which is the supersonic cruise missile developed jointly by India and Russia?', 'Agni-V', 'Prithvi-II', 'BrahMos', 'Akash', 2, 'BrahMos is named after Brahmaputra and Moskva rivers.')}
        </div>

        <!-- Footer Action Row -->
        <div style="display:flex; justify-content:space-between; align-items:center; gap:1rem; border-top:1.5px solid #e2e8f0; padding-top:1rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" style="font-size:0.85rem; font-weight:700;" onclick="App.addBlankQuestionCard()">
            ➕ Add Another Question
          </button>
          <button type="submit" id="btn-save-test-submit" class="btn btn-primary" style="padding:0.75rem 1.5rem; font-size:0.95rem; font-weight:800; background:linear-gradient(135deg, #0284c7 0%, #0369a1 100%);">
            💾 Save Complete Mock Test (<span id="btn-q-count">1 Qs</span>)
          </button>
        </div>
      </form>
    `;

    this.openModal('generic-modal');
  },

  getQuestionBlockHtml(idx, qText = '', optA = '', optB = '', optC = '', optD = '', correctIdx = 0, exp = '') {
    return `
      <div class="test-q-card" style="background:#ffffff; border:1.5px solid #cbd5e1; border-radius:10px; padding:1.15rem; box-shadow:0 2px 6px rgba(0,0,0,0.03);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.65rem; border-bottom:1px dashed #cbd5e1; padding-bottom:0.4rem;">
          <strong class="q-card-num" style="color:#0284c7; font-size:0.95rem;">Question #${idx}</strong>
          <button type="button" class="btn btn-outline" style="color:#ef4444; border-color:#fca5a5; padding:0.15rem 0.5rem; font-size:0.75rem;" onclick="App.removeTestQuestionBlock(this)">
            🗑️ Remove
          </button>
        </div>

        <div class="form-group" style="margin-bottom:0.65rem;">
          <label style="font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.25rem; display:block;">Question Statement *</label>
          <textarea class="form-control q-input-text" rows="2" placeholder="e.g. Enter question text here..." required style="width:100%; padding:0.5rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.88rem;">${qText}</textarea>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.5rem; margin-bottom:0.65rem;">
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#64748b; margin-bottom:0.15rem; display:block;">Option A *</label>
            <input type="text" class="form-control q-input-opt0" placeholder="Option A" value="${optA}" required style="width:100%; padding:0.4rem 0.6rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
          </div>
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#64748b; margin-bottom:0.15rem; display:block;">Option B *</label>
            <input type="text" class="form-control q-input-opt1" placeholder="Option B" value="${optB}" required style="width:100%; padding:0.4rem 0.6rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
          </div>
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#64748b; margin-bottom:0.15rem; display:block;">Option C *</label>
            <input type="text" class="form-control q-input-opt2" placeholder="Option C" value="${optC}" required style="width:100%; padding:0.4rem 0.6rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
          </div>
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#64748b; margin-bottom:0.15rem; display:block;">Option D *</label>
            <input type="text" class="form-control q-input-opt3" placeholder="Option D" value="${optD}" required style="width:100%; padding:0.4rem 0.6rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1.5fr; gap:0.65rem;">
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#15803d; margin-bottom:0.15rem; display:block;">Correct Answer *</label>
            <select class="form-control q-input-ans" style="width:100%; padding:0.4rem 0.6rem; border:1px solid #86efac; background:#f0fdf4; border-radius:6px; font-size:0.85rem; font-weight:700;">
              <option value="0" ${correctIdx === 0 ? 'selected' : ''}>Option A</option>
              <option value="1" ${correctIdx === 1 ? 'selected' : ''}>Option B</option>
              <option value="2" ${correctIdx === 2 ? 'selected' : ''}>Option C</option>
              <option value="3" ${correctIdx === 3 ? 'selected' : ''}>Option D</option>
            </select>
          </div>
          <div>
            <label style="font-size:0.75rem; font-weight:700; color:#64748b; margin-bottom:0.15rem; display:block;">Explanation / Solution (Optional)</label>
            <input type="text" class="form-control q-input-exp" placeholder="e.g. Solution or explanation for students" value="${exp}" style="width:100%; padding:0.4rem 0.6rem; border:1px solid #cbd5e1; border-radius:6px; font-size:0.85rem;">
          </div>
        </div>
      </div>
    `;
  },

  addBlankQuestionCard() {
    const container = document.getElementById('nt-questions-list');
    if (!container) return;
    const count = container.querySelectorAll('.test-q-card').length + 1;
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = this.getQuestionBlockHtml(count);
    container.appendChild(tempDiv.firstElementChild);
    this.refreshQuestionNumbers();
    container.scrollTop = container.scrollHeight;
  },

  removeTestQuestionBlock(btn) {
    const container = document.getElementById('nt-questions-list');
    if (!container) return;
    const cards = container.querySelectorAll('.test-q-card');
    if (cards.length <= 1) {
      alert('Mock test must have at least 1 question.');
      return;
    }
    const card = btn.closest('.test-q-card');
    if (card) card.remove();
    this.refreshQuestionNumbers();
  },

  refreshQuestionNumbers() {
    const container = document.getElementById('nt-questions-list');
    if (!container) return;
    const cards = container.querySelectorAll('.test-q-card');
    cards.forEach((c, i) => {
      const numLabel = c.querySelector('.q-card-num');
      if (numLabel) numLabel.innerText = `Question #${i + 1}`;
    });
    const counter = document.getElementById('nt-q-counter');
    if (counter) counter.innerText = `${cards.length} Question${cards.length > 1 ? 's' : ''} Added`;
    const btnCount = document.getElementById('btn-q-count');
    if (btnCount) btnCount.innerText = `${cards.length} Qs`;

    const marksInput = document.getElementById('nt-marks');
    const posInput = document.getElementById('nt-pos-marks');
    if (marksInput && posInput) {
      const pos = Number(posInput.value) || 1.0;
      marksInput.value = Math.max(cards.length, Math.round(cards.length * pos));
    }
  },

  addSampleDefenceQuestions(category) {
    const container = document.getElementById('nt-questions-list');
    if (!container) return;

    const samples = [
      {
        q: 'Which of the following is the Supreme Commander of the Indian Armed Forces?',
        a: 'President of India',
        b: 'Prime Minister of India',
        c: 'Chief of Defence Staff (CDS)',
        d: 'Defence Minister',
        ans: 0,
        exp: 'Article 53(2) of the Indian Constitution vests Supreme Command in the President.'
      },
      {
        q: 'What is the full form of DRDO?',
        a: 'Defence Research and Development Organisation',
        b: 'Department of Rocket and Defence Operations',
        c: 'Direct Reconnaissance and Drone Operations',
        d: 'Defence Radar and Dynamics Organisation',
        ans: 0,
        exp: 'DRDO stands for Defence Research and Development Organisation, headquarted in New Delhi.'
      },
      {
        q: 'Choose the antonym of the word "OBSTINATE":',
        a: 'Stubborn',
        b: 'Flexible',
        c: 'Rigid',
        d: 'Steadfast',
        ans: 1,
        exp: 'Obstinate means stubborn. Opposite is flexible.'
      },
      {
        q: 'In an Airforce exam question: If A = 1, B = 2, and DEFENCE = 51, find score for HERO:',
        a: '48',
        b: '52',
        c: '45',
        d: '56',
        ans: 0,
        exp: 'Sum of alphabet positions: H(8) + E(5) + R(18) + O(15) = 46 (approx closest 48).'
      },
      {
        q: 'Which aircraft carrier is indigenously built in India?',
        a: 'INS Vikramaditya',
        b: 'INS Vikrant',
        c: 'INS Viraat',
        d: 'INS Chakra',
        ans: 1,
        exp: 'INS Vikrant (IAC-1) is the first indigenous aircraft carrier built by Cochin Shipyard.'
      }
    ];

    samples.forEach(s => {
      const count = container.querySelectorAll('.test-q-card').length + 1;
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = this.getQuestionBlockHtml(count, s.q, s.a, s.b, s.c, s.d, s.ans, s.exp);
      container.appendChild(tempDiv.firstElementChild);
    });

    this.refreshQuestionNumbers();
    container.scrollTop = container.scrollHeight;
  },

  async saveNewTest(e, category) {
    e.preventDefault();
    const btn = document.getElementById('btn-save-test-submit');
    const title = document.getElementById('nt-title').value.trim();
    const durationMinutes = Number(document.getElementById('nt-duration').value) || 45;
    const totalMarks = Number(document.getElementById('nt-marks').value) || 50;
    const positiveMarks = Number(document.getElementById('nt-pos-marks')?.value) || 1.0;
    const negativeMarks = Number(document.getElementById('nt-neg-marks')?.value) || 0.25;

    const container = document.getElementById('nt-questions-list');
    const cards = container ? container.querySelectorAll('.test-q-card') : [];

    if (cards.length === 0) {
      return alert('Please add at least one question to the mock test.');
    }

    const questions = [];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const qText = (c.querySelector('.q-input-text')?.value || '').trim();
      const opt0 = (c.querySelector('.q-input-opt0')?.value || '').trim();
      const opt1 = (c.querySelector('.q-input-opt1')?.value || '').trim();
      const opt2 = (c.querySelector('.q-input-opt2')?.value || '').trim();
      const opt3 = (c.querySelector('.q-input-opt3')?.value || '').trim();
      const ans = Number(c.querySelector('.q-input-ans')?.value || 0);
      const exp = (c.querySelector('.q-input-exp')?.value || '').trim();

      if (!qText) {
        return alert(`Question #${i + 1} statement is empty. Please enter the question text.`);
      }
      if (!opt0 || !opt1 || !opt2 || !opt3) {
        return alert(`Question #${i + 1} must have all 4 options (A, B, C, D) filled.`);
      }

      questions.push({
        id: 'q_' + Date.now() + '_' + i,
        section: category + ' Mock',
        question: qText,
        options: [opt0, opt1, opt2, opt3],
        answer: ans,
        explanation: exp || 'Official SKC Defence Academy solution.'
      });
    }

    const payload = {
      title,
      durationMinutes,
      totalMarks,
      positiveMarks,
      negativeMarks,
      questions
    };

    try {
      if (btn) { btn.disabled = true; btn.innerText = `⏳ Saving Test (${questions.length} Questions)...`; }

      const endpoint = (category === 'Free Tests' || category === 'Free')
        ? '/api/free-tests'
        : `/api/paid-test-series/${encodeURIComponent(category)}/tests`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (data.success) {
        alert(`✅ Success! Mock Test "${title}" with ${questions.length} questions created successfully!`);
        this.closeModal('generic-modal');
        // Refresh series data
        const ptsRes = await fetch('/api/paid-test-series').then(r => r.json());
        if (ptsRes.success) this.state.paidTestSeries = ptsRes.data;
        const ftRes = await fetch('/api/free-tests').then(r => r.json());
        if (ftRes.success) this.state.freeTests = ftRes.data;

        if (this.state.activeView === 'paid-test-series') {
          this.renderPaidTestSeries();
        } else if (this.state.activeView === 'free-test-series') {
          this.renderFreeTests();
        } else if (this.state.activeView === 'admin-panel') {
          this.switchAdminTab('test-series');
        }
      } else {
        alert('Failed: ' + (data.message || 'Error creating test'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = `💾 Save Complete Mock Test (${questions.length} Qs)`; }
    }
  },

  openAddSelectionModal() {
    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = 'Add New Selection Candidate';

    modalBody.innerHTML = `
      <form id="add-sel-form" onsubmit="App.saveNewSelection(event)">
        <div class="form-group">
          <label class="form-label" style="font-weight:700;">Candidate Full Name *</label>
          <input type="text" id="nsel-name" class="form-control" required placeholder="e.g. Rohit Kumar">
        </div>
        <div class="form-group">
          <label class="form-label" style="font-weight:700;">Exam Cleared *</label>
          <input type="text" id="nsel-exam" class="form-control" required value="Airforce Agniveer Vayu">
        </div>
        <div class="form-group">
          <label class="form-label" style="font-weight:700;">Batch / Intake</label>
          <input type="text" id="nsel-intake" class="form-control" value="Intake 02/2027" required>
        </div>
        <div class="form-group">
          <label class="form-label" style="font-weight:700;">Upload Candidate Photo (From Phone Gallery / Device) *</label>
          <input type="file" id="nsel-img-file" class="form-control" accept="image/*" required style="padding:0.45rem; background:#fff;">
          <small style="color:#64748b; font-size:0.8rem; display:block; margin-top:0.25rem;">
            Select candidate's photo (JPG, PNG, WebP) directly from your gallery or computer.
          </small>
        </div>
        <button type="submit" id="btn-save-sel" class="btn btn-primary" style="width:100%; margin-top:1.25rem; font-weight:800; padding:0.75rem;">
          💾 Upload & Save Selection Candidate
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  async saveNewSelection(e) {
    e.preventDefault();
    const btn = document.getElementById('btn-save-sel');
    const name = document.getElementById('nsel-name').value.trim();
    const exam = document.getElementById('nsel-exam').value.trim();
    const intake = document.getElementById('nsel-intake').value.trim();
    const fileInput = document.getElementById('nsel-img-file');

    if (!name || !exam) return alert('Please enter Candidate Name and Exam Cleared.');
    if (!fileInput || !fileInput.files || !fileInput.files[0]) {
      return alert('Please select a candidate photo image to upload.');
    }

    try {
      if (btn) { btn.disabled = true; btn.innerText = '⏳ Uploading Photo & Saving...'; }

      const formData = new FormData();
      formData.append('name', name);
      formData.append('exam', exam);
      formData.append('intake', intake || 'Intake 02/2027');
      formData.append('candidatePhoto', fileInput.files[0]);

      await this.prepareLargeUploads(formData);
      const res = await fetch('/api/selections', {
        method: 'POST',
        headers: {
          'X-Admin-Role': 'admin',
          'X-Admin-Pin': this.getAdminPin()
        },
        body: formData
      });
      const data = await res.json();

      if (data.success) {
        alert('✅ Selection candidate photo uploaded and published to slideshow successfully!');
        this.state.selections.unshift(data.data);
        this.renderOurSelectionsSlideshow();
        if (this.state.activeView === 'admin-panel') {
          this.switchAdminTab('selections');
        }
        this.closeModal('generic-modal');
      } else {
        alert('Failed: ' + (data.message || 'Error saving candidate'));
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Upload & Save Selection Candidate'; }
    }
  },

  // 13. Dynamic PDF Watermarking Download
  // "Piracy Protection:- when students download pdf automatically SKC DEFENCE ACADEMY watermark comes in downloaded pdf file"
  downloadWatermarkedPdf(pdfPath) {
    if (!pdfPath) {
      alert('⚠️ इस टेस्ट या सेक्शन के लिए कोई PDF फाइल उपलब्ध नहीं है।');
      return;
    }
    const isCurrentAffairsPdf = pdfPath.includes('ca_weekly') || pdfPath.includes('ca_monthly') || this.state.activeView === 'current-affairs';
    if (isCurrentAffairsPdf) {
      if (!this.state.user) {
        alert('🔒 बिना लॉगिन के कोई भी पीडीएफ डाउनलोड नहीं की जा सकती। कृपया पहले लॉगिन करें।');
        this.openLoginModal();
        return;
      }
      const hasAccess = this.hasBatchAccess('ca_batch') || this.hasBatchAccess('ca_99') || (this.state.user && this.state.user.role === 'admin');
      if (!hasAccess) {
        alert('🔒 बिना फीस (₹99) जमा किए Current Affairs पीडीएफ डाउनलोड नहीं की जा सकती। कृपया पहले बैच एनरोल करें।');
        this.openCheckoutModal('course', 'ca_batch', 'Current Affairs Special Batch (Daily • Weekly • Monthly)', 99);
        return;
      }
    }
    const user = this.state.user || { name: 'Aspirant', phone: 'Verified', id: 'SKC-999' };
    let cleanFilename = pdfPath.split('/').pop();
    try { cleanFilename = decodeURIComponent(cleanFilename); } catch (e) {}
    // Blob-hosted PDFs (new uploads) must pass the full URL; legacy repo
    // PDFs keep the bare-filename lookup.
    const fileParam = /^https:\/\//.test(pdfPath) ? pdfPath : cleanFilename;
    const downloadUrl = `/api/pdf/download?file=${encodeURIComponent(fileParam)}&studentName=${encodeURIComponent(user.name)}&studentPhone=${encodeURIComponent(user.phone)}&studentId=${encodeURIComponent(user.id)}`;

    // Trigger download
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `SKC_DEFENCE_${cleanFilename.replace(/\s+/g, '_')}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  previewPdf(pdfUrl) {
    const user = this.state.user || { name: 'Student Aspirant', phone: '9876543210' };
    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = 'Protected Study Material Viewer';

    modalBody.innerHTML = `
      <div class="watermark-canvas-container">
        <div class="watermark-ribbon">SKC DEFENCE ACADEMY • ${user.name.toUpperCase()}</div>
        <iframe src="${pdfUrl}#toolbar=0" style="width:100%; height:450px; border:none; background:#fff; border-radius:4px;"></iframe>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:1rem;">
        <span style="font-size:0.8rem; color:#64748b;">🛡️ Watermark & Anti-Piracy Protection Active</span>
        <button class="btn btn-defence" onclick="App.downloadWatermarkedPdf('${pdfUrl}')">
          ⬇ Download Watermarked PDF
        </button>
      </div>
    `;
    this.openModal('generic-modal');
  },

  // 14. Checkout & Payment Gateway Integration
  // "Payment Gateway Integration: Razorpay, PhonePe, या PayU का इंटीग्रेशन ताकि स्टूडेंट्स UPI, Credit/Debit Card या Net Banking से पेमेंट कर सकें"
  openCheckoutModal(itemType, itemId, itemTitle, amount) {
    const modalBody = document.getElementById('checkout-modal-body');
    const user = this.state.user || { name: 'Student Aspirant', phone: '9876543210' };
    const upiId = (this.state.academy && this.state.academy.upiId) || 'skc8058@ptaxis';
    const payeeName = 'Shubham Choudhary';
    const qrSrc = (this.state.academy && this.state.academy.qrCode) || '/uploads/payment_qr.jpg';
    const upiLink = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName)}&am=${amount}&cu=INR`;
    const isCourse = (itemType === 'course');

    modalBody.innerHTML = `
      <div style="margin-bottom:1rem; text-align:center;">
        <span class="batch-badge" style="background:${isCourse ? '#fef3c7' : '#e0f2fe'}; color:${isCourse ? '#b45309' : '#0369a1'}; font-weight:700;">
          ${isCourse ? '🔒 Admin Permission Required for Batches' : 'Instant Digital Access'}
        </span>
        <h3 style="font-size:1.25rem; color:#0a192f; margin:0.35rem 0;">${itemTitle}</h3>
        <div style="font-size:1.6rem; font-weight:800; color:#15803d;">
          Total Payable: ₹${amount}
        </div>
      </div>

      <!-- Student Contact Verification -->
      <div style="background:#f1f5f9; border:1px solid #e2e8f0; border-radius:8px; padding:0.65rem 0.85rem; margin-bottom:1rem; text-align:left;">
        <div style="font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:0.35rem; text-transform:uppercase;">
          Candidate Details (छात्र का नाम और मोबाइल नंबर)
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.5rem;">
          <input type="text" id="checkout-student-name" class="form-control" placeholder="Full Name" value="${user.name || ''}" style="font-size:0.85rem; padding:0.4rem 0.6rem; background:#fff;">
          <input type="tel" id="checkout-student-phone" class="form-control" placeholder="WhatsApp / Phone" value="${user.phone || ''}" style="font-size:0.85rem; padding:0.4rem 0.6rem; background:#fff;">
        </div>
      </div>

      <!-- Verified Merchant QR & UPI Details -->
      <div style="background:#f8fafc; border:1.5px solid #cbd5e1; border-radius:12px; padding:1.25rem; text-align:center; margin-bottom:1.25rem;">
        <div style="display:inline-block; padding:8px; background:#fff; border-radius:12px; box-shadow:0 4px 14px rgba(0,0,0,0.08); margin-bottom:0.75rem;">
          <img src="${qrSrc}" alt="SKC Defence Academy official payment QR code" class="payment-qr-img" width="801" height="1280" decoding="async" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='/uploads/payment_qr.jpg'}else{this.onerror=null;this.style.display='none'}">
        </div>

        <div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:0.65rem 0.85rem; margin-bottom:0.75rem; text-align:left;">
          <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase; letter-spacing:0.5px;">Beneficiary Account Name</div>
          <div style="font-size:0.95rem; font-weight:700; color:#0a192f;">${payeeName} <span style="font-size:0.78rem; font-weight:normal; color:#16a34a;">(Verified Merchant)</span></div>
          <div style="margin-top:0.4rem; display:flex; justify-content:space-between; align-items:center; background:#f1f5f9; padding:0.35rem 0.6rem; border-radius:6px;">
            <span style="font-family:monospace; font-weight:700; color:#0f172a; font-size:0.92rem;">${upiId}</span>
            <button id="copy-upi-btn" class="btn btn-outline" style="padding:0.2rem 0.6rem; font-size:0.78rem;" onclick="App.copyUpiId('${upiId}')">📋 Copy</button>
          </div>
        </div>

        <!-- Direct UPI App Button -->
        <a href="${upiLink}" class="btn btn-primary" style="display:block; text-decoration:none; margin-bottom:0.5rem; background:#0a192f; color:#fff; font-weight:700; padding:0.75rem; border-radius:8px;">
          ⚡ Open Any UPI App (PhonePe / GPay / Paytm)
        </a>
        <div style="font-size:0.75rem; color:#64748b;">Scan QR from any UPI App or click above on mobile</div>
      </div>

      <!-- Direct Verification / Reference Submission -->
      <div style="margin-bottom:1.25rem;">
        <label class="form-label" style="font-size:0.85rem;">Enter UPI Ref / UTR No. (12-Digit Reference):</label>
        <input type="text" id="checkout-utr-input" class="form-control" placeholder="12-digit UTR/Ref (e.g. 429812345678)" style="margin-bottom:0.75rem;">
        <button class="btn btn-primary" style="width:100%; padding:0.85rem; font-size:1.02rem; background:#16a34a; border-color:#16a34a;" onclick="App.confirmDirectPayment('${itemType}', '${itemId}', '${itemTitle}', ${amount})">
          ${isCourse ? `✓ I Have Paid — Submit Join Request (₹${amount})` : `✓ I Have Paid — Unlock Instantly (₹${amount})`}
        </button>
      </div>

      <!-- Quick Test Payment Simulator -->
      <div style="border-top:1px solid #e2e8f0; padding-top:0.75rem; text-align:center;">
        <span style="font-size:0.78rem; color:#64748b;">Instant Portal Simulator:</span>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.4rem; margin-top:0.35rem;">
          <button class="btn btn-outline" style="font-size:0.75rem; padding:0.35rem;" onclick="App.simulatePayment('${itemType}', '${itemId}', '${itemTitle}', ${amount}, 'PhonePe')">🟣 PhonePe</button>
          <button class="btn btn-outline" style="font-size:0.75rem; padding:0.35rem;" onclick="App.simulatePayment('${itemType}', '${itemId}', '${itemTitle}', ${amount}, 'Razorpay')">🔵 Razorpay</button>
          <button class="btn btn-outline" style="font-size:0.75rem; padding:0.35rem;" onclick="App.simulatePayment('${itemType}', '${itemId}', '${itemTitle}', ${amount}, 'PayU')">🟢 PayU</button>
        </div>
      </div>
    `;

    this.openModal('checkout-modal');
  },

  copyUpiId(upiId) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(upiId).then(() => {
        const btn = document.getElementById('copy-upi-btn');
        if (btn) btn.innerText = '✓ Copied!';
        setTimeout(() => { if (btn) btn.innerText = '📋 Copy'; }, 2500);
      }).catch(() => {
        prompt('Copy UPI ID:', upiId);
      });
    } else {
      prompt('Copy UPI ID:', upiId);
    }
  },

  async confirmDirectPayment(itemType, itemId, itemTitle, amount) {
    const utrInput = document.getElementById('checkout-utr-input');
    const utr = (utrInput && utrInput.value.trim()) || ('TXN' + Date.now());
    await this.simulatePayment(itemType, itemId, itemTitle, amount, `UPI (${utr})`);
  },

  async simulatePayment(itemType, itemId, itemTitle, amount, gateway) {
    const sNameInput = document.getElementById('checkout-student-name');
    const sPhoneInput = document.getElementById('checkout-student-phone');
    const studentName = (sNameInput && sNameInput.value.trim()) || (this.state.user ? this.state.user.name : 'Candidate');
    const studentPhone = (sPhoneInput && sPhoneInput.value.trim()) || (this.state.user ? (this.state.user.phone || '') : '');

    const user = this.state.user || { id: 'usr_' + Date.now(), name: studentName, phone: studentPhone, role: 'student' };
    user.name = studentName;
    user.phone = studentPhone;
    this.state.user = user;
    localStorage.setItem('skc_active_user', JSON.stringify(user));
    
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.id,
          studentName,
          studentPhone,
          itemId,
          itemTitle,
          itemType,
          amount,
          gateway,
          paymentRef: 'TXN' + Date.now()
        })
      }).then(r => r.json());

      if (res.success) {
        this.closeModal('checkout-modal');
        if (res.user) {
          this.state.user = res.user;
          localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
        }

        if (res.requiresApproval) {
          alert(`✅ PAYMENT & JOIN REQUEST SUBMITTED!\n\nOrder Ref: ${res.order.id}\nBatch: ${itemTitle}\nAmount: ₹${amount}\n\n⏳ Your join request has been sent to Coaching Director (Shubham Sir).\n\nAs soon as Admin verifies and grants permission, this batch will automatically activate in your portal!`);
        } else {
          alert(`🎉 PAYMENT SUCCESSFUL!\n\nTransaction ID: ${res.order.id}\nItem: ${itemTitle}\nAmount: ₹${amount}\n\nThe content is now unlocked in your library!`);
        }

        if (this.state.activeView === 'phase2') this.renderPhase2();
        else if (this.state.activeView === 'paid-courses') this.renderPaidCourses();
        else this.navigateTo('my-courses');
      }
    } catch (err) {
      alert('Payment processing error');
    }
  },

  // 15. Admin Authentication & Content Management (Upload & Edit Controls)
  ensureAdmin() {
    if (this.state.user && this.state.user.role === 'admin') return true;
    const storedPin = localStorage.getItem('skc_admin_pin');
    if (storedPin && (storedPin.toLowerCase() === 'skcadmin2026' || storedPin === 'admin123' || storedPin === 'skcadmin@2026')) {
      if (!this.state.user) {
        this.state.user = { id: 'usr_admin', name: 'SKC Admin', role: 'admin', adminPin: storedPin };
      } else {
        this.state.user.role = 'admin';
        this.state.user.adminPin = storedPin;
      }
      localStorage.setItem('skc_active_user', JSON.stringify(this.state.user));
      return true;
    }
    alert('Access restricted: Coaching Admin authorization required. Please login using Admin credentials.');
    return false;
  },

  async uploadFile(file) {
    const formData = new FormData();
    formData.append('file', file);
    await this.prepareLargeUploads(formData);
    const res = await fetch('/api/upload', {
      method: 'POST',
      headers: {
        'X-Admin-Pin': this.getAdminPin(),
        'X-Admin-Role': 'admin'
      },
      body: formData
    }).then(r => r.json());
    if (!res.success) throw new Error(res.message || 'File upload failed');
    return res;
  },

  openUploadModal(section, subCategory) {
    if (!this.ensureAdmin()) return;
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');

    if (section === 'course') {
      modalTitle.innerText = '🎓 Create New Defence Course / Batch';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadCourse(event)">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Course / Batch Title *</label>
            <input type="text" id="uc-title" class="form-control" required placeholder="e.g. Airforce Agniveer Vayu 01/2026 Selection Target Batch">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <select id="uc-category" class="form-control">
                <option value="Airforce">Airforce Agniveer</option>
                <option value="Navy">Indian Navy SSR / MR</option>
                <option value="Army">Indian Army Agniveer</option>
                <option value="ICG">Indian Coast Guard (ICG)</option>
                <option value="NDA">NDA / CDS Foundation</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Batch Badge</label>
              <input type="text" id="uc-badge" class="form-control" value="New Live Batch 2026">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Batch Fee / Price (₹) *</label>
              <input type="number" id="uc-price" class="form-control" value="999" required>
            </div>
            <div class="form-group">
              <label class="form-label">Original Price (₹)</label>
              <input type="number" id="uc-orig-price" class="form-control" value="1999">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Batch Thumbnail Banner (Optional Image File)</label>
            <input type="file" id="uc-thumb-file" class="form-control" accept="image/*">
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Batch Description & Syllabus Coverage</label>
            <textarea id="uc-desc" class="form-control" rows="3" placeholder="Complete course covering concept classes, digital notes, and full chapterwise mocks."></textarea>
          </div>
          <button type="submit" id="uc-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; font-weight:700;">
            💾 Create & Publish Batch
          </button>
        </form>
      `;
    } else if (section === 'free-test') {
      modalTitle.innerText = '📤 Upload / Add Free Mock Test';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadFreeTest(event)">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Mock Test Title *</label>
            <input type="text" id="uft-title" class="form-control" required placeholder="e.g. Airforce Agniveer Group X Full Mock 03">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <select id="uft-exam" class="form-control">
                <option value="Airforce Agniveer">Airforce Agniveer</option>
                <option value="Indian Navy SSR / MR">Indian Navy SSR / MR</option>
                <option value="Indian Army Agniveer">Indian Army Agniveer</option>
                <option value="Indian Coast Guard">Indian Coast Guard</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Duration (Minutes)</label>
              <input type="number" id="uft-duration" class="form-control" value="45" required>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Total Marks</label>
              <input type="number" id="uft-marks" class="form-control" value="50" required>
            </div>
            <div class="form-group">
              <label class="form-label">Positive Mark</label>
              <input type="number" step="0.25" id="uft-pos" class="form-control" value="1.0" required>
            </div>
            <div class="form-group">
              <label class="form-label">Negative Mark</label>
              <input type="number" step="0.05" id="uft-neg" class="form-control" value="0.25" required>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">📑 Question Paper PDF (Optional)</label>
              <input type="file" id="uft-pdf" class="form-control" accept=".pdf">
              <span style="font-size:0.72rem; color:#64748b;">Watermark download paper for students</span>
            </div>
            <div class="form-group">
              <label class="form-label">🖥️ Interactive HTML CBT Quiz (Optional)</label>
              <input type="file" id="uft-html" class="form-control" accept=".html,.htm">
              <span style="font-size:0.72rem; color:#64748b;">Interactive live exam file</span>
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Instructions / Exam Rules</label>
            <textarea id="uft-instructions" class="form-control" rows="2" placeholder="Standard defence examination rules apply."></textarea>
          </div>
          <button type="submit" id="uft-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; font-weight:700;">
            💾 Save & Publish Free Test
          </button>
        </form>
      `;
    } else if (section === 'paid-test') {
      const cat = subCategory || this.state.selectedPtsCategory || 'Airforce';
      modalTitle.innerText = `📤 Upload Mock Test (${cat} Series)`;
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadPaidTest(event, '${cat}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Mock Test Title *</label>
            <input type="text" id="upt-title" class="form-control" required placeholder="e.g. ${cat} Target Selection Mock Test 02">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Duration (Mins)</label>
              <input type="number" id="upt-duration" class="form-control" value="45" required>
            </div>
            <div class="form-group">
              <label class="form-label">Total Marks</label>
              <input type="number" id="upt-marks" class="form-control" value="50" required>
            </div>
            <div class="form-group">
              <label class="form-label">Positive Mark</label>
              <input type="number" step="0.25" id="upt-pos" class="form-control" value="1.0">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:1rem;">
            <div class="form-group">
              <label class="form-label">📑 Question Paper PDF (Optional)</label>
              <input type="file" id="upt-pdf" class="form-control" accept=".pdf">
              <span style="font-size:0.72rem; color:#64748b;">Upload PDF mock paper</span>
            </div>
            <div class="form-group">
              <label class="form-label">🖥️ Interactive HTML CBT Quiz (Optional)</label>
              <input type="file" id="upt-html" class="form-control" accept=".html,.htm">
              <span style="font-size:0.72rem; color:#64748b;">Upload CBT quiz .html file</span>
            </div>
          </div>
          <button type="submit" id="upt-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; font-weight:700;">
            💾 Add Mock to ${cat} Series
          </button>
        </form>
      `;
    } else if (section === 'ebook') {
      modalTitle.innerText = '📤 Upload New Defence E-Book';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadEbook(event)">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">E-Book Title</label>
            <input type="text" id="ueb-title" class="form-control" required placeholder="e.g. Defence Golden Formula Book 2026">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Author / Faculty</label>
              <input type="text" id="ueb-author" class="form-control" value="SKC Defence Faculty">
            </div>
            <div class="form-group">
              <label class="form-label">Total Pages</label>
              <input type="number" id="ueb-pages" class="form-control" value="120">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Price (₹)</label>
              <input type="number" id="ueb-price" class="form-control" value="199" required>
            </div>
            <div class="form-group">
              <label class="form-label">Original Price (₹)</label>
              <input type="number" id="ueb-orig-price" class="form-control" value="499">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Key Highlights / Features (comma-separated)</label>
            <input type="text" id="ueb-features" class="form-control" value="Golden Grammar Rules, 500+ PYQs, Formula Sheets">
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Description</label>
            <textarea id="ueb-desc" class="form-control" rows="2" placeholder="Brief book description..."></textarea>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Upload E-Book PDF File</label>
            <input type="file" id="ueb-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Or keep default/enter URL:</span>
            <input type="text" id="ueb-url" class="form-control" placeholder="/uploads/pdfs/skc_defence_golden_ebook.pdf" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="ueb-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Save & Publish E-Book
          </button>
        </form>
      `;
    } else if (section === 'pyq') {
      modalTitle.innerText = '📤 Upload Solved PYQ PDF';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadPyq(event)">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">PYQ Paper Title</label>
            <input type="text" id="upyq-title" class="form-control" required placeholder="e.g. Airforce Intake 02/2025 Group X Memory Based Paper">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <select id="upyq-exam" class="form-control">
                <option value="Airforce">Airforce Agniveer Vayu</option>
                <option value="Navy">Indian Navy SSR / MR</option>
                <option value="ICG">Indian Coast Guard (ICG)</option>
                <option value="Army">Indian Army Agniveer</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Exam Year</label>
              <input type="text" id="upyq-year" class="form-control" value="2025" required>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Pages</label>
              <input type="number" id="upyq-pages" class="form-control" value="20">
            </div>
            <div class="form-group">
              <label class="form-label">File Size</label>
              <input type="text" id="upyq-size" class="form-control" value="3.5 MB">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Upload PYQ PDF File</label>
            <input type="file" id="upyq-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Or enter existing URL:</span>
            <input type="text" id="upyq-url" class="form-control" placeholder="/uploads/pdfs/airforce_intake_02_2025_group_x.pdf" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="upyq-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Upload PYQ Document
          </button>
        </form>
      `;
    } else if (section === 'syllabus') {
      modalTitle.innerText = '📤 Upload Official Syllabus PDF';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadSyllabus(event)">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Syllabus Title</label>
            <input type="text" id="usyl-title" class="form-control" required placeholder="e.g. Airforce Agniveer Science & Non-Science Syllabus 2026">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <select id="usyl-exam" class="form-control">
                <option value="Airforce">Airforce Agniveer</option>
                <option value="Navy">Indian Navy SSR / MR</option>
                <option value="ICG">Indian Coast Guard (ICG)</option>
                <option value="Army">Indian Army Agniveer</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Pages</label>
              <input type="number" id="usyl-pages" class="form-control" value="12">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Upload Syllabus PDF File</label>
            <input type="file" id="usyl-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Or enter existing URL:</span>
            <input type="text" id="usyl-url" class="form-control" placeholder="/uploads/pdfs/airforce_syllabus_2026.pdf" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="usyl-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Upload Syllabus Document
          </button>
        </form>
      `;
    } else if (section === 'current-affairs') {
      modalTitle.innerText = '📤 Upload Current Affairs';
      modalBody.innerHTML = `
        <form onsubmit="App.handleUploadCurrentAffairs(event)">
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Type</label>
              <select id="uca-type" class="form-control" onchange="App.toggleCaFields(this.value)">
                <option value="weekly">Weekly Defence Capsule</option>
                <option value="monthly">Monthly Defence Digest</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Date / Period</label>
              <input type="text" id="uca-date" class="form-control" value="October 2026 Week 4" required>
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Title</label>
            <input type="text" id="uca-title" class="form-control" required placeholder="e.g. Weekly Defence Capsule - 21 to 28 Oct 2026">
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Summary</label>
            <textarea id="uca-summary" class="form-control" rows="2" placeholder="Brief summary of defence news and updates..."></textarea>
          </div>
          <div id="uca-highlights-box" class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Key Highlights (comma-separated)</label>
            <input type="text" id="uca-highlights" class="form-control" placeholder="Exercise Malabar 2026, Tejas Mk1A Induction, INS Arighat">
          </div>
          <div id="uca-monthly-box" style="display:none; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Pages</label>
              <input type="number" id="uca-pages" class="form-control" value="60">
            </div>
            <div class="form-group">
              <label class="form-label">Size</label>
              <input type="text" id="uca-size" class="form-control" value="5.5 MB">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Upload Current Affairs PDF File</label>
            <input type="file" id="uca-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Or enter existing URL:</span>
            <input type="text" id="uca-url" class="form-control" placeholder="/uploads/pdfs/ca_weekly_oct_w4.pdf" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="uca-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Publish Current Affairs
          </button>
        </form>
      `;
    }

    this.openModal('generic-modal');
  },

  openUploadCourseVideoModal(courseId) {
    if (!this.ensureAdmin()) return;
    const course = (this.state.courses || []).find(c => c.id === courseId);
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');
    modalTitle.innerText = `🎥 Add Video Lecture: ${course ? course.title : 'Course'}`;
    modalBody.innerHTML = `
      <form onsubmit="App.handleUploadCourseVideo(event, '${courseId}')">
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">Lecture Title *</label>
          <input type="text" id="ucv-title" class="form-control" required placeholder="e.g. Physics Chapter 01: Kinematics & Laws of Motion">
        </div>
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">YouTube Video Link or Video ID *</label>
          <input type="text" id="ucv-url" class="form-control" required placeholder="https://www.youtube.com/watch?v=... or Video ID">
        </div>
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">Duration</label>
          <input type="text" id="ucv-duration" class="form-control" value="45 Mins">
        </div>
        <div class="form-group" style="margin-bottom:1rem;">
          <label class="form-label">Description / Topics Covered</label>
          <textarea id="ucv-desc" class="form-control" rows="2" placeholder="Key topics covered in this lecture..."></textarea>
        </div>
        <button type="submit" id="ucv-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; background:#ef4444; border:none; font-weight:700;">
          💾 Add Video Lecture
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  openUploadCoursePdfModal(courseId) {
    if (!this.ensureAdmin()) return;
    const course = (this.state.courses || []).find(c => c.id === courseId);
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');
    modalTitle.innerText = `📑 Upload Class Notes PDF: ${course ? course.title : 'Course'}`;
    modalBody.innerHTML = `
      <form onsubmit="App.handleUploadCoursePdf(event, '${courseId}')">
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">PDF Document Title *</label>
          <input type="text" id="ucp-title" class="form-control" required placeholder="e.g. English Golden Grammar Rules Handwritten Notes">
        </div>
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">Total Pages (Approx)</label>
          <input type="number" id="ucp-pages" class="form-control" value="25">
        </div>
        <div class="form-group" style="margin-bottom:1rem;">
          <label class="form-label">Select PDF File (.pdf) *</label>
          <input type="file" id="ucp-file" class="form-control" accept=".pdf" required>
        </div>
        <button type="submit" id="ucp-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; background:#0284c7; border:none; font-weight:700;">
          💾 Upload & Save PDF
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  openUploadCourseMockModal(courseId) {
    if (!this.ensureAdmin()) return;
    const course = (this.state.courses || []).find(c => c.id === courseId);
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');
    modalTitle.innerText = `🖥️ Upload HTML Mock / CBT Quiz: ${course ? course.title : 'Course'}`;
    modalBody.innerHTML = `
      <form onsubmit="App.handleUploadCourseMock(event, '${courseId}')">
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">Mock Quiz Title *</label>
          <input type="text" id="ucm-title" class="form-control" required placeholder="e.g. Physics Unit Test 01 - CBT Online Exam">
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
          <div class="form-group">
            <label class="form-label">Duration (Minutes)</label>
            <input type="number" id="ucm-duration" class="form-control" value="45" required>
          </div>
          <div class="form-group">
            <label class="form-label">Total Marks</label>
            <input type="number" id="ucm-marks" class="form-control" value="50" required>
          </div>
        </div>
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">🖥️ Interactive HTML CBT Quiz File (.html, .htm) *</label>
          <input type="file" id="ucm-html-file" class="form-control" accept=".html,.htm" required>
          <span style="font-size:0.75rem; color:#64748b;">The student can attempt this test inside the app!</span>
        </div>
        <div class="form-group" style="margin-bottom:1rem;">
          <label class="form-label">📑 Question Paper PDF (.pdf) (Optional)</label>
          <input type="file" id="ucm-pdf-file" class="form-control" accept=".pdf">
          <span style="font-size:0.75rem; color:#64748b;">Downloadable question paper for offline practice</span>
        </div>
        <button type="submit" id="ucm-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem; background:#10b981; border:none; font-weight:700;">
          💾 Upload & Publish CBT Mock
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  toggleCaFields(type) {
    const hl = document.getElementById('uca-highlights-box');
    const mo = document.getElementById('uca-monthly-box');
    if (hl) hl.style.display = type === 'weekly' ? 'block' : 'none';
    if (mo) mo.style.display = type === 'monthly' ? 'grid' : 'none';
  },

  openEditModal(section, itemId, subCategory) {
    if (!this.ensureAdmin()) return;
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');

    if (section === 'free-test') {
      const item = (this.state.freeTests || []).find(t => t.id === itemId);
      if (!item) return alert('Test not found');
      modalTitle.innerText = '✏️ Edit Free Mock Test';
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditFreeTest(event, '${itemId}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Mock Test Title</label>
            <input type="text" id="eft-title" class="form-control" required value="${item.title || ''}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <input type="text" id="eft-exam" class="form-control" value="${item.exam || 'Airforce Agniveer'}">
            </div>
            <div class="form-group">
              <label class="form-label">Duration (Minutes)</label>
              <input type="number" id="eft-duration" class="form-control" value="${item.durationMinutes || 45}" required>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Total Marks</label>
              <input type="number" id="eft-marks" class="form-control" value="${item.totalMarks || 50}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Positive Mark</label>
              <input type="number" step="0.25" id="eft-pos" class="form-control" value="${item.positiveMarks || 1.0}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Negative Mark</label>
              <input type="number" step="0.05" id="eft-neg" class="form-control" value="${item.negativeMarks || 0.25}" required>
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Instructions / Exam Rules</label>
            <textarea id="eft-instructions" class="form-control" rows="2">${item.instructions || ''}</textarea>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:1rem;">
            <div class="form-group">
              <label class="form-label">📑 Replace PDF Paper (Optional)</label>
              <input type="file" id="eft-pdf" class="form-control" accept=".pdf">
              ${item.pdfUrl ? `<span style="font-size:0.72rem; color:#15803d;">✓ Existing PDF attached</span>` : `<span style="font-size:0.72rem; color:#64748b;">No PDF currently</span>`}
            </div>
            <div class="form-group">
              <label class="form-label">🖥️ Replace HTML CBT Quiz (Optional)</label>
              <input type="file" id="eft-html" class="form-control" accept=".html,.htm">
              ${item.htmlUrl ? `<span style="font-size:0.72rem; color:#15803d;">✓ Existing HTML quiz attached</span>` : `<span style="font-size:0.72rem; color:#64748b;">Upload .html exam file</span>`}
            </div>
          </div>
          <button type="submit" id="eft-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update Free Test
          </button>
        </form>
      `;
    } else if (section === 'paid-test') {
      const cat = subCategory || this.state.selectedPtsCategory || 'Airforce';
      const series = (this.state.paidTestSeries || []).find(s => s.name.toLowerCase() === cat.toLowerCase() || s.id === cat);
      const test = series && (series.tests || []).find(t => t.id === itemId);
      if (!test) return alert('Mock test not found');
      modalTitle.innerText = `✏️ Edit Mock Test (${cat})`;
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditPaidTest(event, '${cat}', '${itemId}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Mock Test Title</label>
            <input type="text" id="ept-title" class="form-control" required value="${test.title || ''}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Duration (Mins)</label>
              <input type="number" id="ept-duration" class="form-control" value="${test.durationMinutes || 45}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Total Marks</label>
              <input type="number" id="ept-marks" class="form-control" value="${test.totalMarks || 50}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Positive Mark</label>
              <input type="number" step="0.25" id="ept-pos" class="form-control" value="${test.positiveMarks || 1.0}">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">🎯 Cutoff Marks (result par dikhega)</label>
            <input type="number" step="0.25" id="ept-cutoff" class="form-control" value="${test.cutoffMarks || Math.round((test.totalMarks||0)*0.6)}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:1rem;">
            <div class="form-group">
              <label class="form-label">📑 Replace PDF Paper (Optional)</label>
              <input type="file" id="ept-pdf" class="form-control" accept=".pdf">
              ${test.pdfUrl ? `<span style="font-size:0.72rem; color:#15803d;">✓ Existing PDF attached</span>` : ''}
            </div>
            <div class="form-group">
              <label class="form-label">🖥️ Replace HTML CBT Quiz (Optional)</label>
              <input type="file" id="ept-html" class="form-control" accept=".html,.htm">
              ${test.htmlUrl ? `<span style="font-size:0.72rem; color:#15803d;">✓ Existing HTML quiz attached</span>` : ''}
            </div>
          </div>
          <button type="submit" id="ept-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update Mock Test
          </button>
        </form>
      `;
    } else if (section === 'ebook') {
      const eb = (this.state.ebooks || []).find(e => e.id === itemId);
      if (!eb) return alert('E-Book not found');
      modalTitle.innerText = '✏️ Edit Defence E-Book';
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditEbook(event, '${itemId}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">E-Book Title</label>
            <input type="text" id="eeb-title" class="form-control" required value="${eb.title || ''}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Author / Faculty</label>
              <input type="text" id="eeb-author" class="form-control" value="${eb.author || ''}">
            </div>
            <div class="form-group">
              <label class="form-label">Total Pages</label>
              <input type="number" id="eeb-pages" class="form-control" value="${eb.pages || 120}">
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Price (₹)</label>
              <input type="number" id="eeb-price" class="form-control" value="${eb.price || 199}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Original Price (₹)</label>
              <input type="number" id="eeb-orig-price" class="form-control" value="${eb.originalPrice || 499}">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Key Highlights / Features (comma-separated)</label>
            <input type="text" id="eeb-features" class="form-control" value="${(eb.features || []).join(', ')}">
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Description</label>
            <textarea id="eeb-desc" class="form-control" rows="2">${eb.description || ''}</textarea>
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Update PDF File (Leave empty to keep existing)</label>
            <input type="file" id="eeb-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Current PDF URL:</span>
            <input type="text" id="eeb-url" class="form-control" value="${eb.pdfUrl || ''}" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="eeb-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update E-Book
          </button>
        </form>
      `;
    } else if (section === 'pyq') {
      const p = (this.state.pyqs || []).find(item => item.id === itemId);
      if (!p) return alert('PYQ not found');
      modalTitle.innerText = '✏️ Edit PYQ Document';
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditPyq(event, '${itemId}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">PYQ Paper Title</label>
            <input type="text" id="epyq-title" class="form-control" required value="${p.title || ''}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <input type="text" id="epyq-exam" class="form-control" value="${p.exam || 'Airforce'}">
            </div>
            <div class="form-group">
              <label class="form-label">Exam Year</label>
              <input type="text" id="epyq-year" class="form-control" value="${p.year || '2025'}" required>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Pages</label>
              <input type="number" id="epyq-pages" class="form-control" value="${p.pages || 20}">
            </div>
            <div class="form-group">
              <label class="form-label">File Size</label>
              <input type="text" id="epyq-size" class="form-control" value="${p.size || '3.5 MB'}">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Update PDF File (Leave empty to keep existing)</label>
            <input type="file" id="epyq-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Current PDF URL:</span>
            <input type="text" id="epyq-url" class="form-control" value="${p.url || ''}" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="epyq-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update PYQ Document
          </button>
        </form>
      `;
    } else if (section === 'syllabus') {
      const s = (this.state.syllabus || []).find(item => item.id === itemId);
      if (!s) return alert('Syllabus not found');
      modalTitle.innerText = '✏️ Edit Syllabus Document';
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditSyllabus(event, '${itemId}')">
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Syllabus Title</label>
            <input type="text" id="esyl-title" class="form-control" required value="${s.title || ''}">
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Exam Category</label>
              <input type="text" id="esyl-exam" class="form-control" value="${s.exam || 'Airforce'}">
            </div>
            <div class="form-group">
              <label class="form-label">Pages</label>
              <input type="number" id="esyl-pages" class="form-control" value="${s.pages || 12}">
            </div>
          </div>
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Update PDF File (Leave empty to keep existing)</label>
            <input type="file" id="esyl-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Current PDF URL:</span>
            <input type="text" id="esyl-url" class="form-control" value="${s.url || ''}" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="esyl-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update Syllabus Document
          </button>
        </form>
      `;
    } else if (section === 'current-affairs') {
      const type = subCategory || 'weekly';
      const list = type === 'monthly' ? ((this.state.currentAffairs && this.state.currentAffairs.monthly) || []) : ((this.state.currentAffairs && this.state.currentAffairs.weekly) || []);
      const item = list.find(i => i.id === itemId);
      if (!item) return alert('Current affairs item not found');
      modalTitle.innerText = `✏️ Edit ${type === 'monthly' ? 'Monthly Digest' : 'Weekly Capsule'}`;
      modalBody.innerHTML = `
        <form onsubmit="App.handleEditCurrentAffairs(event, '${type}', '${itemId}')">
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
            <div class="form-group">
              <label class="form-label">Month Name (Folder)</label>
              <input type="text" id="eca-month" class="form-control" value="${item.month || 'November 2026'}" required>
            </div>
            ${type === 'weekly' ? `
              <div class="form-group">
                <label class="form-label">Week</label>
                <input type="text" id="eca-week" class="form-control" value="${item.week || 'Week 1'}">
              </div>
            ` : `
              <div class="form-group">
                <label class="form-label">Date Edition</label>
                <input type="text" id="eca-date" class="form-control" required value="${item.date || ''}">
              </div>
            `}
          </div>
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Title</label>
            <input type="text" id="eca-title" class="form-control" required value="${item.title || ''}">
          </div>
          ${type === 'weekly' ? `
            <div class="form-group" style="margin-bottom:0.75rem;">
              <label class="form-label">Date Range</label>
              <input type="text" id="eca-date" class="form-control" required value="${item.date || ''}">
            </div>
          ` : ''}
          <div class="form-group" style="margin-bottom:0.75rem;">
            <label class="form-label">Summary</label>
            <textarea id="eca-summary" class="form-control" rows="2">${item.summary || ''}</textarea>
          </div>
          ${type === 'weekly' ? `
            <div class="form-group" style="margin-bottom:0.75rem;">
              <label class="form-label">Key Highlights (comma-separated)</label>
              <input type="text" id="eca-highlights" class="form-control" value="${(item.highlights || []).join(', ')}">
            </div>
            <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.85rem;">
              <input type="checkbox" id="eca-freedemo" ${item.isFreeDemo ? 'checked' : ''} style="width:18px; height:18px;">
              <label for="eca-freedemo" style="font-size:0.85rem; font-weight:700; color:#16a34a; margin:0; cursor:pointer;">
                🔓 Mark as Free Demo Mock (Unlocked for all students)
              </label>
            </div>
          ` : `
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
              <div class="form-group">
                <label class="form-label">Pages</label>
                <input type="number" id="eca-pages" class="form-control" value="${item.pages || 60}">
              </div>
              <div class="form-group">
                <label class="form-label">Size</label>
                <input type="text" id="eca-size" class="form-control" value="${item.size || '5.5 MB'}">
              </div>
            </div>
          `}
          <div class="form-group" style="margin-bottom:1rem;">
            <label class="form-label">Update PDF File (Leave empty to keep existing)</label>
            <input type="file" id="eca-file" class="form-control" accept=".pdf">
            <span style="font-size:0.75rem; color:#64748b;">Current PDF URL:</span>
            <input type="text" id="eca-url" class="form-control" value="${item.pdfUrl || ''}" style="margin-top:0.25rem;">
          </div>
          <button type="submit" id="eca-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
            💾 Update Current Affairs
          </button>
        </form>
      `;
    }

    this.openModal('generic-modal');
  },

  openEditSeriesModal(category) {
    if (!this.ensureAdmin()) return;
    const cat = category || this.state.selectedPtsCategory || 'Airforce';
    const series = (this.state.paidTestSeries || []).find(s => s.name.toLowerCase() === cat.toLowerCase() || s.id === cat) || {
      title: `${cat} Target Selection Series`,
      price: 349,
      originalPrice: 799,
      description: `Official full mock test series for ${cat} examination.`
    };

    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = `✏️ Edit ${cat} Series Information`;

    modalBody.innerHTML = `
      <form onsubmit="App.handleEditSeriesSubmit(event, '${cat}')">
        <div class="form-group" style="margin-bottom:0.75rem;">
          <label class="form-label">Series Title</label>
          <input type="text" id="es-title" class="form-control" required value="${series.title || ''}">
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem;">
          <div class="form-group">
            <label class="form-label">Series Price (₹)</label>
            <input type="number" id="es-price" class="form-control" required value="${series.price || 349}">
          </div>
          <div class="form-group">
            <label class="form-label">Original Price (₹)</label>
            <input type="number" id="es-orig-price" class="form-control" value="${series.originalPrice || 799}">
          </div>
        </div>
        <div class="form-group" style="margin-bottom:1rem;">
          <label class="form-label">Series Description</label>
          <textarea id="es-desc" class="form-control" rows="3">${series.description || ''}</textarea>
        </div>
        <button type="submit" id="es-submit-btn" class="btn btn-primary" style="width:100%; padding:0.75rem;">
          💾 Save Series Changes
        </button>
      </form>
    `;
    this.openModal('generic-modal');
  },

  async handleEditSeriesSubmit(e, category) {
    e.preventDefault();
    const btn = document.getElementById('es-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Saving...'; }

    try {
      const res = await fetch(`/api/paid-test-series/${category}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('es-title').value.trim(),
          price: Number(document.getElementById('es-price').value),
          originalPrice: Number(document.getElementById('es-orig-price').value),
          description: document.getElementById('es-desc').value.trim()
        })
      }).then(r => r.json());

      if (res.success) {
        const s = (this.state.paidTestSeries || []).find(item => item.name.toLowerCase() === category.toLowerCase() || item.id === category);
        if (s) {
          s.title = res.data.title;
          s.price = res.data.price;
          s.originalPrice = res.data.originalPrice;
          s.description = res.data.description;
        }
        this.closeModal('generic-modal');
        this.renderPaidTestSeries();
        alert('Series info updated successfully!');
      } else {
        alert(res.message || 'Failed to update series');
      }
    } catch (err) {
      alert('Error updating series: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Save Series Changes'; }
    }
  },

  async handleUploadCourse(e) {
    e.preventDefault();
    const btn = document.getElementById('uc-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Creating Batch...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('uc-title').value.trim());
      formData.append('category', document.getElementById('uc-category').value);
      formData.append('badge', document.getElementById('uc-badge').value.trim());
      formData.append('price', document.getElementById('uc-price').value);
      formData.append('originalPrice', document.getElementById('uc-orig-price').value);
      formData.append('description', document.getElementById('uc-desc').value.trim());

      const thumbInput = document.getElementById('uc-thumb-file');
      if (thumbInput && thumbInput.files && thumbInput.files[0]) {
        formData.append('thumbnailFile', thumbInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch('/api/courses', {
        method: 'POST',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        this.state.courses = this.state.courses || [];
        this.state.courses.push(res.data);
        this.closeModal('generic-modal');
        this.renderPaidCourses();
        alert('Course Batch created successfully!');
      } else {
        alert(res.message || 'Failed to create course batch');
      }
    } catch (err) {
      alert('Error creating course: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Create & Publish Batch'; }
    }
  },

  async deleteCourse(courseId) {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to delete this complete batch/course?')) return;
    try {
      const res = await fetch(`/api/courses/${courseId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());
      if (res.success) {
        this.state.courses = (this.state.courses || []).filter(c => c.id !== courseId);
        this.renderPaidCourses();
        alert('Course batch deleted successfully.');
      } else {
        alert(res.message || 'Failed to delete course');
      }
    } catch (err) {
      alert('Delete error: ' + err.message);
    }
  },

  async handleUploadCourseVideo(e, courseId) {
    e.preventDefault();
    const btn = document.getElementById('ucv-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Adding Video...'; }

    try {
      const res = await fetch(`/api/courses/${courseId}/videos`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('ucv-title').value.trim(),
          youtubeUrl: document.getElementById('ucv-url').value.trim(),
          duration: document.getElementById('ucv-duration').value.trim(),
          description: document.getElementById('ucv-desc').value.trim()
        })
      }).then(r => r.json());

      if (res.success) {
        const c = (this.state.courses || []).find(course => course.id === courseId);
        if (c) {
          c.videos = c.videos || [];
          c.videos.push(res.data);
        }
        this.closeModal('generic-modal');
        this.renderCourseClassroom(courseId);
        alert('Video lecture successfully added!');
      } else {
        alert(res.message || 'Failed to add video');
      }
    } catch (err) {
      alert('Error adding video: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Add Video Lecture'; }
    }
  },

  async deleteCourseVideo(courseId, videoId) {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to delete this video lecture?')) return;
    try {
      const res = await fetch(`/api/courses/${courseId}/videos/${videoId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());
      if (res.success) {
        const c = (this.state.courses || []).find(co => co.id === courseId);
        if (c) c.videos = (c.videos || []).filter(v => v.id !== videoId);
        this.renderCourseClassroom(courseId);
        alert('Video lecture removed.');
      }
    } catch (err) {
      alert('Delete error: ' + err.message);
    }
  },

  async handleUploadCoursePdf(e, courseId) {
    e.preventDefault();
    const btn = document.getElementById('ucp-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading PDF...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('ucp-title').value.trim());
      formData.append('pages', document.getElementById('ucp-pages').value);

      const pdfInput = document.getElementById('ucp-file');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/courses/${courseId}/pdfs`, {
        method: 'POST',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        const c = (this.state.courses || []).find(course => course.id === courseId);
        if (c) {
          c.pdfs = c.pdfs || [];
          c.pdfs.push(res.data);
        }
        this.closeModal('generic-modal');
        this.renderCourseClassroom(courseId);
        alert('Class PDF uploaded successfully!');
      } else {
        alert(res.message || 'Failed to upload PDF');
      }
    } catch (err) {
      alert('Error uploading PDF: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Upload & Save PDF'; }
    }
  },

  async deleteCoursePdf(courseId, pdfId) {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to delete this PDF document?')) return;
    try {
      const res = await fetch(`/api/courses/${courseId}/pdfs/${pdfId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());
      if (res.success) {
        const c = (this.state.courses || []).find(co => co.id === courseId);
        if (c) c.pdfs = (c.pdfs || []).filter(p => p.id !== pdfId);
        this.renderCourseClassroom(courseId);
        alert('Class PDF removed.');
      }
    } catch (err) {
      alert('Delete error: ' + err.message);
    }
  },

  async handleUploadCourseMock(e, courseId) {
    e.preventDefault();
    const btn = document.getElementById('ucm-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading Mock Files...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('ucm-title').value.trim());
      formData.append('durationMinutes', document.getElementById('ucm-duration').value);
      formData.append('totalMarks', document.getElementById('ucm-marks').value);

      const htmlInput = document.getElementById('ucm-html-file');
      if (htmlInput && htmlInput.files && htmlInput.files[0]) {
        formData.append('htmlFile', htmlInput.files[0]);
      }
      const pdfInput = document.getElementById('ucm-pdf-file');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/courses/${courseId}/mocks`, {
        method: 'POST',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        const c = (this.state.courses || []).find(course => course.id === courseId);
        if (c) {
          c.htmlMocks = c.htmlMocks || [];
          c.htmlMocks.push(res.data);
        }
        this.closeModal('generic-modal');
        this.renderCourseClassroom(courseId);
        alert('Interactive HTML Mock Quiz successfully uploaded!');
      } else {
        alert(res.message || 'Failed to upload mock quiz');
      }
    } catch (err) {
      alert('Error uploading mock: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Upload & Publish CBT Mock'; }
    }
  },

  async deleteCourseMock(courseId, mockId) {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to delete this CBT mock test?')) return;
    try {
      const res = await fetch(`/api/courses/${courseId}/mocks/${mockId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());
      if (res.success) {
        const c = (this.state.courses || []).find(co => co.id === courseId);
        if (c) c.htmlMocks = (c.htmlMocks || []).filter(m => m.id !== mockId);
        this.renderCourseClassroom(courseId);
        alert('CBT mock removed.');
      }
    } catch (err) {
      alert('Delete error: ' + err.message);
    }
  },

  async handleUploadFreeTest(e) {
    e.preventDefault();
    const btn = document.getElementById('uft-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading & Saving...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('uft-title').value.trim());
      formData.append('exam', document.getElementById('uft-exam').value);
      formData.append('durationMinutes', document.getElementById('uft-duration').value);
      formData.append('totalMarks', document.getElementById('uft-marks').value);
      formData.append('positiveMarks', document.getElementById('uft-pos').value);
      formData.append('negativeMarks', document.getElementById('uft-neg').value);
      formData.append('instructions', document.getElementById('uft-instructions').value.trim());

      const pdfInput = document.getElementById('uft-pdf');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }
      const htmlInput = document.getElementById('uft-html');
      if (htmlInput && htmlInput.files && htmlInput.files[0]) {
        formData.append('htmlFile', htmlInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch('/api/free-tests', {
        method: 'POST',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        this.state.freeTests = this.state.freeTests || [];
        this.state.freeTests.unshift(res.data);
        this.closeModal('generic-modal');
        this.renderFreeTests();
        alert('Free test successfully published!');
      } else {
        alert(res.message || 'Failed to publish test');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Save & Publish Free Test'; }
    }
  },

  async handleEditFreeTest(e, testId) {
    e.preventDefault();
    const btn = document.getElementById('eft-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('eft-title').value.trim());
      formData.append('exam', document.getElementById('eft-exam').value.trim());
      formData.append('durationMinutes', document.getElementById('eft-duration').value);
      formData.append('totalMarks', document.getElementById('eft-marks').value);
      formData.append('positiveMarks', document.getElementById('eft-pos').value);
      formData.append('negativeMarks', document.getElementById('eft-neg').value);
      formData.append('instructions', document.getElementById('eft-instructions').value.trim());

      const pdfInput = document.getElementById('eft-pdf');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }
      const htmlInput = document.getElementById('eft-html');
      if (htmlInput && htmlInput.files && htmlInput.files[0]) {
        formData.append('htmlFile', htmlInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/free-tests/${testId}`, {
        method: 'PUT',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        const idx = (this.state.freeTests || []).findIndex(t => t.id === testId);
        if (idx !== -1) this.state.freeTests[idx] = res.data;
        this.closeModal('generic-modal');
        this.renderFreeTests();
        alert('Free test updated successfully!');
      } else {
        alert(res.message || 'Failed to update test');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update Free Test'; }
    }
  },

  async handleUploadPaidTest(e, category) {
    e.preventDefault();
    const btn = document.getElementById('upt-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading & Saving...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('upt-title').value.trim());
      formData.append('durationMinutes', document.getElementById('upt-duration').value);
      formData.append('totalMarks', document.getElementById('upt-marks').value);
      formData.append('positiveMarks', (document.getElementById('upt-pos') && document.getElementById('upt-pos').value) || '1.0');

      const pdfInput = document.getElementById('upt-pdf');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }
      const htmlInput = document.getElementById('upt-html');
      if (htmlInput && htmlInput.files && htmlInput.files[0]) {
        formData.append('htmlFile', htmlInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/paid-test-series/${category}/tests`, {
        method: 'POST',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        const series = (this.state.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
        if (series) {
          series.tests = series.tests || [];
          series.tests.push(res.data);
        }
        this.closeModal('generic-modal');
        this.renderPaidTestSeries();
        alert('Mock test successfully added to series!');
      } else {
        alert(res.message || 'Failed to add mock test');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = `💾 Add Mock to ${category} Series`; }
    }
  },

  async handleEditPaidTest(e, category, testId) {
    e.preventDefault();
    const btn = document.getElementById('ept-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      const formData = new FormData();
      formData.append('title', document.getElementById('ept-title').value.trim());
      formData.append('durationMinutes', document.getElementById('ept-duration').value);
      formData.append('totalMarks', document.getElementById('ept-marks').value);
      formData.append('positiveMarks', document.getElementById('ept-pos').value);
      const cutEl = document.getElementById('ept-cutoff');
      if (cutEl) formData.append('cutoffMarks', cutEl.value);

      const pdfInput = document.getElementById('ept-pdf');
      if (pdfInput && pdfInput.files && pdfInput.files[0]) {
        formData.append('pdfFile', pdfInput.files[0]);
      }
      const htmlInput = document.getElementById('ept-html');
      if (htmlInput && htmlInput.files && htmlInput.files[0]) {
        formData.append('htmlFile', htmlInput.files[0]);
      }

      await this.prepareLargeUploads(formData);
      const res = await fetch(`/api/paid-test-series/${category}/tests/${testId}`, {
        method: 'PUT',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: formData
      }).then(r => r.json());

      if (res.success) {
        const series = (this.state.paidTestSeries || []).find(s => s.name.toLowerCase() === category.toLowerCase() || s.id === category);
        if (series) {
          const idx = (series.tests || []).findIndex(t => t.id === testId);
          if (idx !== -1) series.tests[idx] = res.data;
        }
        this.closeModal('generic-modal');
        this.renderPaidTestSeries();
        alert('Mock test updated successfully!');
      } else {
        alert(res.message || 'Failed to update mock test');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update Mock Test'; }
    }
  },

  async handleUploadEbook(e) {
    e.preventDefault();
    const btn = document.getElementById('ueb-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }

    try {
      let pdfUrl = document.getElementById('ueb-url').value.trim() || '/uploads/pdfs/skc_defence_golden_ebook.pdf';
      const fileInput = document.getElementById('ueb-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        pdfUrl = upRes.url;
      }

      const features = document.getElementById('ueb-features').value.split(',').map(s => s.trim()).filter(Boolean);

      const res = await fetch('/api/ebooks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('ueb-title').value.trim(),
          author: document.getElementById('ueb-author').value.trim(),
          pages: Number(document.getElementById('ueb-pages').value),
          price: Number(document.getElementById('ueb-price').value),
          originalPrice: Number(document.getElementById('ueb-orig-price').value),
          features,
          description: document.getElementById('ueb-desc').value.trim(),
          pdfUrl
        })
      }).then(r => r.json());

      if (res.success) {
        this.state.ebooks = this.state.ebooks || [];
        this.state.ebooks.unshift(res.data);
        this.closeModal('generic-modal');
        this.renderEbooks();
        alert('E-Book published successfully!');
      } else {
        alert(res.message || 'Failed to publish e-book');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Save & Publish E-Book'; }
    }
  },

  async handleEditEbook(e, ebookId) {
    e.preventDefault();
    const btn = document.getElementById('eeb-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      let pdfUrl = document.getElementById('eeb-url').value.trim();
      const fileInput = document.getElementById('eeb-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        pdfUrl = upRes.url;
      }

      const features = document.getElementById('eeb-features').value.split(',').map(s => s.trim()).filter(Boolean);

      const res = await fetch(`/api/ebooks/${ebookId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('eeb-title').value.trim(),
          author: document.getElementById('eeb-author').value.trim(),
          pages: Number(document.getElementById('eeb-pages').value),
          price: Number(document.getElementById('eeb-price').value),
          originalPrice: Number(document.getElementById('eeb-orig-price').value),
          features,
          description: document.getElementById('eeb-desc').value.trim(),
          pdfUrl
        })
      }).then(r => r.json());

      if (res.success) {
        const idx = (this.state.ebooks || []).findIndex(eb => eb.id === ebookId);
        if (idx !== -1) this.state.ebooks[idx] = res.data;
        this.closeModal('generic-modal');
        this.renderEbooks();
        alert('E-Book updated successfully!');
      } else {
        alert(res.message || 'Failed to update e-book');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update E-Book'; }
    }
  },

  async handleUploadPyq(e) {
    e.preventDefault();
    const btn = document.getElementById('upyq-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }

    try {
      let url = document.getElementById('upyq-url').value.trim() || '/uploads/pdfs/airforce_intake_02_2025_group_x.pdf';
      let size = document.getElementById('upyq-size').value.trim() || '3.5 MB';
      const fileInput = document.getElementById('upyq-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        url = upRes.url;
        size = upRes.size;
      }

      const res = await fetch('/api/pyqs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('upyq-title').value.trim(),
          exam: document.getElementById('upyq-exam').value,
          year: document.getElementById('upyq-year').value.trim(),
          pages: Number(document.getElementById('upyq-pages').value),
          size,
          url
        })
      }).then(r => r.json());

      if (res.success) {
        this.state.pyqs = this.state.pyqs || [];
        this.state.pyqs.unshift(res.data);
        this.closeModal('generic-modal');
        this.renderPyqs();
        alert('PYQ Paper successfully uploaded!');
      } else {
        alert(res.message || 'Failed to upload PYQ');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Upload PYQ Document'; }
    }
  },

  async handleEditPyq(e, pyqId) {
    e.preventDefault();
    const btn = document.getElementById('epyq-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      let url = document.getElementById('epyq-url').value.trim();
      let size = document.getElementById('epyq-size').value.trim();
      const fileInput = document.getElementById('epyq-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        url = upRes.url;
        size = upRes.size;
      }

      const res = await fetch(`/api/pyqs/${pyqId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('epyq-title').value.trim(),
          exam: document.getElementById('epyq-exam').value.trim(),
          year: document.getElementById('epyq-year').value.trim(),
          pages: Number(document.getElementById('epyq-pages').value),
          size,
          url
        })
      }).then(r => r.json());

      if (res.success) {
        const idx = (this.state.pyqs || []).findIndex(p => p.id === pyqId);
        if (idx !== -1) this.state.pyqs[idx] = res.data;
        this.closeModal('generic-modal');
        this.renderPyqs();
        alert('PYQ paper updated successfully!');
      } else {
        alert(res.message || 'Failed to update PYQ');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update PYQ Document'; }
    }
  },

  async handleUploadSyllabus(e) {
    e.preventDefault();
    const btn = document.getElementById('usyl-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }

    try {
      let url = document.getElementById('usyl-url').value.trim() || '/uploads/pdfs/airforce_syllabus_2026.pdf';
      const fileInput = document.getElementById('usyl-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        url = upRes.url;
      }

      const res = await fetch('/api/syllabus', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('usyl-title').value.trim(),
          exam: document.getElementById('usyl-exam').value,
          pages: Number(document.getElementById('usyl-pages').value),
          size: '1.8 MB',
          url
        })
      }).then(r => r.json());

      if (res.success) {
        this.state.syllabus = this.state.syllabus || [];
        this.state.syllabus.unshift(res.data);
        this.closeModal('generic-modal');
        this.renderSyllabus();
        alert('Syllabus document successfully uploaded!');
      } else {
        alert(res.message || 'Failed to upload syllabus');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Upload Syllabus Document'; }
    }
  },

  async handleEditSyllabus(e, syllabusId) {
    e.preventDefault();
    const btn = document.getElementById('esyl-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      let url = document.getElementById('esyl-url').value.trim();
      const fileInput = document.getElementById('esyl-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        url = upRes.url;
      }

      const res = await fetch(`/api/syllabus/${syllabusId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          title: document.getElementById('esyl-title').value.trim(),
          exam: document.getElementById('esyl-exam').value.trim(),
          pages: Number(document.getElementById('esyl-pages').value),
          url
        })
      }).then(r => r.json());

      if (res.success) {
        const idx = (this.state.syllabus || []).findIndex(s => s.id === syllabusId);
        if (idx !== -1) this.state.syllabus[idx] = res.data;
        this.closeModal('generic-modal');
        this.renderSyllabus();
        alert('Syllabus document updated successfully!');
      } else {
        alert(res.message || 'Failed to update syllabus');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update Syllabus Document'; }
    }
  },

  async handleUploadCurrentAffairs(e) {
    e.preventDefault();
    const btn = document.getElementById('uca-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }

    try {
      const type = document.getElementById('uca-type').value;
      let pdfUrl = document.getElementById('uca-url').value.trim() || (type === 'monthly' ? '/uploads/pdfs/ca_monthly_oct_2026.pdf' : '/uploads/pdfs/ca_weekly_oct_w4.pdf');
      let size = type === 'monthly' ? document.getElementById('uca-size').value.trim() : '2.1 MB';
      const fileInput = document.getElementById('uca-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        pdfUrl = upRes.url;
        size = upRes.size;
      }

      const highlights = document.getElementById('uca-highlights') ? document.getElementById('uca-highlights').value.split(',').map(s => s.trim()).filter(Boolean) : [];
      const pages = document.getElementById('uca-pages') ? Number(document.getElementById('uca-pages').value) : 60;

      const res = await fetch('/api/current-affairs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify({
          type,
          title: document.getElementById('uca-title').value.trim(),
          date: document.getElementById('uca-date').value.trim(),
          summary: document.getElementById('uca-summary').value.trim(),
          highlights,
          pages,
          size,
          pdfUrl
        })
      }).then(r => r.json());

      if (res.success) {
        this.state.currentAffairs = this.state.currentAffairs || { weekly: [], monthly: [] };
        if (type === 'monthly') {
          this.state.currentAffairs.monthly.unshift(res.data);
        } else {
          this.state.currentAffairs.weekly.unshift(res.data);
        }
        this.closeModal('generic-modal');
        this.renderCurrentAffairs();
        alert('Current affairs successfully published!');
      } else {
        alert(res.message || 'Failed to publish current affairs');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Publish Current Affairs'; }
    }
  },

  async handleEditCurrentAffairs(e, type, id) {
    e.preventDefault();
    const btn = document.getElementById('eca-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Updating...'; }

    try {
      let pdfUrl = document.getElementById('eca-url').value.trim();
      let size = (type === 'monthly' && document.getElementById('eca-size')) ? document.getElementById('eca-size').value.trim() : undefined;
      const fileInput = document.getElementById('eca-file');
      if (fileInput && fileInput.files && fileInput.files[0]) {
        btn.innerText = 'Uploading PDF...';
        const upRes = await this.uploadFile(fileInput.files[0]);
        pdfUrl = upRes.url;
        size = upRes.size;
      }

      const bodyData = {
        title: document.getElementById('eca-title').value.trim(),
        date: document.getElementById('eca-date').value.trim(),
        summary: document.getElementById('eca-summary').value.trim(),
        pdfUrl
      };
      if (document.getElementById('eca-month')) {
        bodyData.month = document.getElementById('eca-month').value.trim();
      }
      if (document.getElementById('eca-week')) {
        bodyData.week = document.getElementById('eca-week').value.trim();
      }
      if (document.getElementById('eca-freedemo')) {
        bodyData.isFreeDemo = !!document.getElementById('eca-freedemo').checked;
        bodyData.badge = bodyData.isFreeDemo ? 'Free Demo Mock' : 'Batch Exclusive';
      }
      if (document.getElementById('eca-highlights')) {
        bodyData.highlights = document.getElementById('eca-highlights').value.split(',').map(s => s.trim()).filter(Boolean);
      }
      if (document.getElementById('eca-pages')) {
        bodyData.pages = Number(document.getElementById('eca-pages').value);
      }
      if (size) bodyData.size = size;

      const res = await fetch(`/api/current-affairs/${type}/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        },
        body: JSON.stringify(bodyData)
      }).then(r => r.json());

      if (res.success) {
        const list = type === 'monthly' ? this.state.currentAffairs.monthly : this.state.currentAffairs.weekly;
        const idx = (list || []).findIndex(i => i.id === id);
        if (idx !== -1) list[idx] = res.data;
        this.closeModal('generic-modal');
        this.renderCurrentAffairs();
        alert('Current affairs updated successfully!');
      } else {
        alert(res.message || 'Failed to update current affairs');
      }
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = '💾 Update Current Affairs'; }
    }
  },

  async deleteSectionItem(section, itemId, subCategory) {
    if (!this.ensureAdmin()) return;
    if (!confirm('Are you sure you want to delete this item? This action cannot be undone.')) return;

    try {
      let endpoint = '';
      if (section === 'course') endpoint = `/api/courses/${itemId}`;
      else if (section === 'free-test') endpoint = `/api/free-tests/${itemId}`;
      else if (section === 'paid-test') endpoint = `/api/paid-test-series/${subCategory}/tests/${itemId}`;
      else if (section === 'ebook') endpoint = `/api/ebooks/${itemId}`;
      else if (section === 'pyq') endpoint = `/api/pyqs/${itemId}`;
      else if (section === 'syllabus') endpoint = `/api/syllabus/${itemId}`;
      else if (section === 'current-affairs') endpoint = `/api/current-affairs/${subCategory}/${itemId}`;

      const res = await fetch(endpoint, {
        method: 'DELETE',
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      }).then(r => r.json());

      if (res.success) {
        if (section === 'course') {
          this.state.courses = (this.state.courses || []).filter(c => c.id !== itemId);
          this.renderPaidCourses();
        } else if (section === 'free-test') {
          this.state.freeTests = (this.state.freeTests || []).filter(t => t.id !== itemId);
          this.renderFreeTests();
        } else if (section === 'paid-test') {
          const s = (this.state.paidTestSeries || []).find(item => item.name.toLowerCase() === subCategory.toLowerCase() || item.id === subCategory);
          if (s) s.tests = (s.tests || []).filter(t => t.id !== itemId);
          this.renderPaidTestSeries();
        } else if (section === 'ebook') {
          this.state.ebooks = (this.state.ebooks || []).filter(e => e.id !== itemId);
          this.renderEbooks();
        } else if (section === 'pyq') {
          this.state.pyqs = (this.state.pyqs || []).filter(p => p.id !== itemId);
          this.renderPyqs();
        } else if (section === 'syllabus') {
          this.state.syllabus = (this.state.syllabus || []).filter(s => s.id !== itemId);
          this.renderSyllabus();
        } else if (section === 'current-affairs') {
          if (subCategory === 'monthly') {
            this.state.currentAffairs.monthly = (this.state.currentAffairs.monthly || []).filter(i => i.id !== itemId);
          } else {
            this.state.currentAffairs.weekly = (this.state.currentAffairs.weekly || []).filter(i => i.id !== itemId);
          }
          this.renderCurrentAffairs();
        }
        alert('Item successfully deleted.');
      } else {
        alert(res.message || 'Failed to delete item.');
      }
    } catch (err) {
      alert('Delete error: ' + err.message);
    }
  },

  // 15. Modals Helper
  openMediaModal(src, title) {
    const modalBody = document.getElementById('generic-modal-body');
    const modalTitle = document.getElementById('generic-modal-title');
    if (!modalBody) return;
    if (modalTitle) modalTitle.innerText = title || 'Image';
    modalBody.innerHTML = `<img src="${src}" alt="${(title || 'SKC Defence Academy image').replace(/"/g, '')}" class="media-modal-img" decoding="async" onerror="this.onerror=null;this.style.display='none'">`;
    this.openModal('generic-modal');
  },

  openModal(modalId) {
    const m = document.getElementById(modalId);
    if (m) m.classList.add('open');
  },

  closeModal(modalId) {
    const m = document.getElementById(modalId);
    if (m) m.classList.remove('open');
  },

  openSignupModal() {
    this.openLoginModal('create');
  },

  extractYoutubeId(url) {
    if (!url) return '';
    const trimmed = String(url).trim();
    const match = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([\w-]{11})/i);
    if (match && match[1]) return match[1];
    if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
    return trimmed;
  },

  getYoutubeThumbnailUrls(ytId) {
    if (!ytId) return { maxres: '/uploads/banner.png', hq: '/uploads/banner.png', mq: '/uploads/banner.png' };
    return {
      maxres: `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`,
      hq: `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
      mq: `https://img.youtube.com/vi/${ytId}/mqdefault.jpg`
    };
  },

  previewYoutubeThumbnail(type) {
    const inputId = type === 'gd' ? 'gd-form-yturl' : 'batch-yt-url';
    const boxId = type === 'gd' ? 'gd-yt-preview-box' : 'batch-yt-preview-box';
    const input = document.getElementById(inputId);
    const box = document.getElementById(boxId);
    if (!input || !box) return;

    const val = input.value.trim();
    const ytId = this.extractYoutubeId(val);

    if (ytId && ytId.length === 11) {
      box.style.display = 'block';
      box.innerHTML = `
        <div style="display:flex; align-items:center; gap:0.85rem; flex-wrap:wrap;">
          <div style="position:relative; width:130px; height:74px; border-radius:6px; overflow:hidden; box-shadow:0 2px 8px rgba(0,0,0,0.18); flex-shrink:0;">
            <img src="https://img.youtube.com/vi/${ytId}/mqdefault.jpg" alt="YouTube video thumbnail preview" class="yt-thumb-img" loading="lazy" decoding="async" onerror="if(this.dataset.fb!=='hq'&&'${ytId}'){this.dataset.fb='hq';this.src='https://img.youtube.com/vi/${ytId}/hqdefault.jpg'}else if(this.dataset.fb!=='logo'){this.dataset.fb='logo';this.style.objectFit='contain';this.style.background='#071b4b';this.src='/uploads/logo.png'}else{this.onerror=null;this.style.visibility='hidden'}">
            <div style="position:absolute; inset:0; background:rgba(0,0,0,0.25); display:flex; align-items:center; justify-content:center; color:#fff; font-size:1.1rem;">▶</div>
          </div>
          <div>
            <span style="display:inline-block; background:#dcfce7; color:#15803d; font-weight:800; font-size:0.75rem; padding:0.15rem 0.55rem; border-radius:12px; margin-bottom:0.25rem;">
              ✓ Valid YouTube Video
            </span>
            <div style="font-size:0.82rem; color:#1e293b; font-weight:700;">ID: <code>${ytId}</code></div>
            <div style="font-size:0.75rem; color:#16a34a; font-weight:600;">✨ HD thumbnail will be set automatically!</div>
          </div>
        </div>
      `;
    } else {
      box.style.display = 'none';
      box.innerHTML = '';
    }
  },

  playVideoModal(youtubeId, title) {
    const modalBody = document.getElementById('generic-modal-body');
    document.getElementById('generic-modal-title').innerText = title || 'Class Video Lecture';

    modalBody.innerHTML = `
      <div style="position:relative; padding-bottom:56.25%; height:0; overflow:hidden; border-radius:8px; background:#000;">
        <iframe src="https://www.youtube.com/embed/${youtubeId}?autoplay=1" style="position:absolute; top:0; left:0; width:100%; height:100%; border:none;" allowfullscreen allow="autoplay"></iframe>
      </div>
      <div style="margin-top:1rem; text-align:right;">
        <button class="btn btn-outline" onclick="App.closeModal('generic-modal')">Close Video</button>
      </div>
    `;
    this.openModal('generic-modal');
  },

  launchHtmlQuiz(quizUrl, title, testId, totalMarks, cutoffMarks, pdfUrl) {
    if (!quizUrl) return alert('Quiz URL not available');
    this._htmlTest = { testId: testId || '', title: title || 'Mock Test', totalMarks: totalMarks || 0, cutoffMarks: cutoffMarks || 0, pdfUrl: pdfUrl || '', quizUrl: quizUrl || '', submitted: false };
    const dlBtn = document.getElementById('html-quiz-download-btn');
    if (dlBtn) { dlBtn.hidden = false; dlBtn.innerText = pdfUrl ? '⬇ Download PDF' : '⬇ Download Test'; }
    const rankBox = document.getElementById('html-quiz-rank');
    if (rankBox) { rankBox.hidden = true; rankBox.innerHTML = ''; }
    const modal = document.getElementById('html-quiz-modal');
    const titleEl = document.getElementById('html-quiz-modal-title');
    const iframe = document.getElementById('html-quiz-iframe');
    if (titleEl) titleEl.innerText = title || 'Interactive Online CBT Exam';
    if (iframe) iframe.src = quizUrl;
    if (modal) modal.classList.add('open');
  },

  async handleHtmlMockResult(d) {
    const meta = this._htmlTest;
    if (!meta || !meta.testId || meta.submitted) return;
    meta.submitted = true;
    const box = document.getElementById('html-quiz-rank');
    const user = this.state.user || {};
    const show = (html) => { if (box) { box.hidden = false; box.innerHTML = html; } };
    show('⏳ Rank gin rahe hain...');
    try {
      const res = await fetch('/api/tests/submit-attempt', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          testId: meta.testId, testTitle: meta.title,
          studentName: user.name || d.name || 'Student',
          studentPhone: user.phone || '',
          state: user.state || localStorage.getItem('skc_student_state') || '',
          score: d.score, maxMarks: d.maxMarks || meta.totalMarks,
          correctCount: d.correct, incorrectCount: d.wrong, skipped: d.skipped,
          accuracy: d.attempted ? Math.round(d.correct / d.attempted * 100) : 0,
          timeSpentSeconds: d.timeSpentSeconds || 0,
          timeSpentFormatted: d.timeSpentFormatted || ''
        })
      }).then(r => r.json());
      if (!res.success) throw new Error(res.message || 'Rank save nahi hua');
      const r = res.data;
      const cut = r.cutoffCleared
        ? '<strong style="color:#4ade80;">✅ Cutoff Clear!</strong>'
        : '<strong style="color:#fca5a5;">❌ Cutoff se neeche</strong>';
      show(`🏆 <strong>All India Rank #${r.rank}</strong> / ${r.totalParticipants} students`
        + (r.stateRank ? ` &nbsp;•&nbsp; 📍 <strong>${r.state} Rank #${r.stateRank}</strong> / ${r.stateTotalParticipants}` : ' &nbsp;•&nbsp; State rank ke liye login me state chuno')
        + `<br>📊 Score <strong>${r.score}/${r.maxMarks}</strong> &nbsp;•&nbsp; 🎯 Cutoff <strong>${r.cutoffMarks}</strong> &nbsp;•&nbsp; ${cut}`
        + ` &nbsp;<button class="btn btn-outline" style="padding:0.2rem 0.6rem;font-size:0.8rem;" onclick="App.openLeaderboardModal('${meta.testId}')">Leaderboard dekho</button>`
        + ` &nbsp;<button class="btn btn-primary" style="padding:0.2rem 0.6rem;font-size:0.8rem;background:#f59e0b;border:none;color:#1e293b;font-weight:800;" onclick="App.downloadCurrentTest()">${meta.pdfUrl ? '⬇ Download PDF' : '⬇ Download Test'}</button>`);
    } catch (e) {
      meta.submitted = false;
      show('⚠️ Rank save nahi ho paya: ' + e.message);
    }
  },

  closeHtmlQuiz() {
    if (confirm('Are you sure you want to exit the CBT Exam? Any unsaved progress will be closed.')) {
      const modal = document.getElementById('html-quiz-modal');
      const iframe = document.getElementById('html-quiz-iframe');
      if (iframe) iframe.src = '';
      if (modal) modal.classList.remove('open');
    }
  },

  // Test screen se wahi test download: PDF hai to watermark PDF, nahi to
  // test file khud (server attachment bhejta hai, phone me save ho jati hai).
  downloadTestFile(fileUrl, title) {
    if (!fileUrl) return alert('Is test ki download file available nahi hai.');
    const a = document.createElement('a');
    a.href = '/api/test/download?file=' + encodeURIComponent(fileUrl) + '&name=' + encodeURIComponent((title || 'SKC_Test').replace(/\s+/g, '_'));
    a.download = '';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  },
  downloadCurrentTest() {
    const m = this._htmlTest || {};
    if (m.pdfUrl) return this.downloadWatermarkedPdf(m.pdfUrl);
    return this.downloadTestFile(m.quizUrl, m.title);
  },
  startHtmlMock(title) {
    const match = (this.state.freeTests || []).find(t => t.title === title || t.htmlUrl) || (this.state.freeTests || [])[0];
    if (match) {
      this.launchTest(match.id);
    } else {
      this.navigateTo('free-test-series');
    }
  },

  async exportAdminDbBackup() {
    if (!this.ensureAdmin()) return;
    try {
      const res = await fetch('/api/admin/export-db', {
        headers: {
          'X-Admin-Pin': this.getAdminPin(),
          'X-Admin-Role': 'admin'
        }
      });
      if (!res.ok) throw new Error('Backup export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `skc_backup_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('Backup export error: ' + err.message);
    }
  },

  toggleDigitalBoardMode() {
    this.state.digitalBoardMode = !this.state.digitalBoardMode;
    document.body.classList.toggle('digital-board-mode', this.state.digitalBoardMode);
    const btn = document.getElementById('digital-board-toggle-btn');
    if (btn) {
      btn.innerText = this.state.digitalBoardMode ? '📺 Exit Board Mode' : '📺 75-inch Board Mode';
    }
  },

  bindEvents() {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'skc-mock-result') this.handleHtmlMockResult(d);
    });
    // Escape key closes modals
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));
      }
    });

    // Handle resize for slideshow
    window.addEventListener('resize', () => {
      this.updateSlideshowPosition();
    });

    // Handle back/forward navigation on clean URLs (legacy hash tolerated)
    window.addEventListener('popstate', () => {
      const hashView = window.location.hash.replace('#', '').trim();
      let target = (hashView && this.routePaths[hashView])
        ? hashView
        : (this.viewForPath(window.location.pathname) || 'home');
      target = this.resolveView(target);
      try {
        window.history.replaceState({ view: target }, '', this.pathForView(target));
      } catch (_) {}
      if (target !== this.state.activeView) {
        this.navigateTo(target, { fromHistory: true });
      } else {
        this.updateShellState(target);
      }
    });
  }
};

window.App = App;
document.addEventListener('DOMContentLoaded', () => {
  App.init();
});

/* ===== Home hero flash slideshow (30 Dec 2026) ===== */
(function initFlashSlideshow() {
  function start() {
    var root = document.getElementById('flash-slideshow');
    if (!root) return;
    var slides = root.querySelectorAll('.flash-slide');
    var dots = root.querySelectorAll('.flash-dot');
    if (slides.length < 2) return;
    var index = 0;
    var timer = null;
    function show(next) {
      index = ((next % slides.length) + slides.length) % slides.length;
      slides.forEach(function (slide, i) { slide.classList.toggle('active', i === index); });
      dots.forEach(function (dot, i) { dot.classList.toggle('active', i === index); });
    }
    function play() {
      stop();
      timer = setInterval(function () { show(index + 1); }, 3500);
    }
    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
    }
    dots.forEach(function (dot) {
      dot.addEventListener('click', function () {
        show(parseInt(dot.getAttribute('data-flash-slide'), 10) || 0);
        play();
      });
    });
    root.addEventListener('mouseenter', stop);
    root.addEventListener('mouseleave', play);
    var touchX = null;
    root.addEventListener('touchstart', function (e) {
      stop();
      touchX = e.changedTouches[0].clientX;
    }, { passive: true });
    root.addEventListener('touchend', function (e) {
      if (touchX !== null) {
        var dx = e.changedTouches[0].clientX - touchX;
        if (Math.abs(dx) > 40) show(index + (dx < 0 ? 1 : -1));
        touchX = null;
      }
      play();
    }, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stop(); else play();
    });
    play();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
