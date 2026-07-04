"use strict";

module.exports = {
  testEnvironment: "jsdom",
  testEnvironmentOptions: {
    url: "http://localhost/ztpAutomationGraph-dev/",
  },
  testMatch: ["<rootDir>/tests/**/*.test.js"],
};
