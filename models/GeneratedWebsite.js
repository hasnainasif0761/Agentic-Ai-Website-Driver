const mongoose = require('mongoose');
const User = require('./User');
const AgentSetup = require('./AgentSetup');

const generatedWebsiteSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'AiUser',
            required: true,
            index: true
        },
        agentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'AgentSetup',
            required: true,
            index: true
        },
        slug: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        businessName: {
            type: String,
            required: true,
            trim: true
        },
        mode: {
            type: String,
            enum: ['standard', 'custom'],
            default: 'standard'
        },
        planType: {
            type: String,
            enum: ['free', 'basic', 'silver', 'golden'],
            default: 'free'
        },
        customPrompt: {
            type: String,
            default: ''
        },
        customImages: {
            type: [String],
            default: []
        },
        missingFieldsProvided: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        },
        maxImagesAllowed: {
            type: Number,
            default: 3
        },
        modelUsed: {
            type: String,
            default: ''
        },
        htmlContent: {
            type: String,
            required: true
        },
        version: {
            type: Number,
            default: 1
        },
        lastRegeneratedAt: {
            type: Date,
            default: Date.now
        },
        isPublished: {
            type: Boolean,
            default: true
        }
    },
    { timestamps: true }
);

module.exports =
    mongoose.models.GeneratedWebsite ||
    mongoose.model('GeneratedWebsite', generatedWebsiteSchema);