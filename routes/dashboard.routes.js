const express = require('express');
const {
    connectDatabase,
    saveDatabaseSetup,
    inspectSpreadsheetTabs,
    visitor_chat,
    approvedPlanFunc,
    planUpgradeFunc,
    getRecentSetups,
    getLeadHistoryByVisitor,
    chat_analytics,
    getDashboardStats,
    handleFetchdata,
    handleAgentChat,
    fetchDatabases,
    fetchTables,
    updateDatabaseSetup,
    deleteDatabase,
    getExcelSheet
} = require('../controller/dashboard.controller');

const {
    inspectWebsiteReadiness,
    generateWebsite,
    serveLiveWebsite,
    adminGetAllGeneratedWebsites,
    adminToggleWebsiteStatus,
    getUserWebsites,
    updateGeneratedWebsite
} = require('../controller/websiteGenerator.controller'); // apne folder path ke mutabiq check kar lein

const { authMiddleware } = require('../middleware/authMiddleware');
const multer = require('multer');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

// Existing Dashboard & Agent Routes
router.post('/connect-db', connectDatabase);
router.get('/excel-sheet',authMiddleware, getExcelSheet)
router.post('/chat-agent', handleAgentChat);
router.post('/fetch-databases', fetchDatabases);
router.post('/fetch-tables', fetchTables);
router.post('/inspect-tabs', authMiddleware, upload.single('excelFile'), inspectSpreadsheetTabs);
router.post('/save-setup', authMiddleware, upload.single('excelFile'), saveDatabaseSetup);
router.get('/recent-setups', authMiddleware, getRecentSetups);
router.get('/stats', authMiddleware, getDashboardStats);
router.post('/fetch-sheet-columns', upload.single('excelFile'), handleFetchdata);
router.get('/chat-analytics/:agentId', chat_analytics);
router.get('/lead-history/:visitorId', authMiddleware, getLeadHistoryByVisitor);
router.post('/request-plan-upgrade', authMiddleware, planUpgradeFunc);
router.post('/admin/approve-plan/:agentId', approvedPlanFunc);
router.get('/visitor-chats/:visitorId', visitor_chat);
router.put('/setups/:setupId', authMiddleware, updateDatabaseSetup);
router.delete('/setups/:setupId', deleteDatabase)

// New AI Website Generator & Live Link Routes
router.post('/inspect-website-data', authMiddleware, inspectWebsiteReadiness);
router.post('/generate-website', authMiddleware, generateWebsite);
router.get('/site/:slug', serveLiveWebsite);
router.get('/websites', authMiddleware, getUserWebsites);
router.put('/websites/:siteId', authMiddleware, updateGeneratedWebsite);
router.get('/admin/generated-websites', authMiddleware,  adminGetAllGeneratedWebsites);
router.patch('/admin/generated-websites/:siteId/status', authMiddleware,  adminToggleWebsiteStatus);

module.exports = router;
