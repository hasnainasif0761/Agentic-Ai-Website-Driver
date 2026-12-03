const mongoose = require('mongoose');

const planSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },
        slug: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true
        },
        priceMonthly: {
            type: Number,
            default: 0,
            min: 0
        },
        currency: {
            type: String,
            enum: ['USD', 'PKR'],
            default: 'USD'
        },
        validityDays: {
            type: Number,
            default: 30,
            min: 1
        },
        messageQuota: {
            type: Number,
            default: 500,
            min: 0
        },
        isUnlimited: {
            type: Boolean,
            default: false
        },
        maxWebsites: {
            type: Number,
            default: 1,
            min: 1
        },
        standardMaxImages: {
            type: Number,
            default: 2,
            min: 0
        },
        customMaxImages: {
            type: Number,
            default: 4,
            min: 0
        },
        customAllowed: {
            type: Boolean,
            default: false
        },
        customPromptMaxChars: {
            type: Number,
            default: 500,
            min: 0
        },
        isPopular: {
            type: Boolean,
            default: false
        },
        isActive: {
            type: Boolean,
            default: true
        },
        description: {
            type: String,
            default: '',
            trim: true
        },
        features: {
            type: [String],
            default: []
        }
    },
    { timestamps: true }
);

module.exports = mongoose.model('Plan', planSchema);